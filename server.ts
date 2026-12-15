import express from 'express';
import path from 'path';
import { mkdir, readFile, writeFile, unlink } from 'fs/promises';
import { randomUUID } from 'crypto';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import multer from 'multer';
import { checkConsultantQueryingEmployeePolicy, checkIsOutOfDomain, retrievePolicyContext, validateEmployeeId, generateLocalPolicyResponse } from './src/utils/ragEngine';
import { INITIAL_CONSULTANT_POLICIES, INITIAL_EMPLOYEE_POLICIES, INSIGHTE_COMPANY_PROFILE } from './src/data/defaultPolicies';
import {
  DocumentPage,
  DraftPolicyModule,
  PolicyCategory,
  PolicyDocumentRecord,
  PolicyProvision,
  PolicyRole
} from './src/types';
import {
  buildBuiltinDocuments,
  computeFingerprint,
  createProvisionVersionSnapshot,
  flattenProvisions,
  hydrateCategoryStructure,
  hydratePolicies,
  normalizePolicyText,
  rebuildCategoryDerivedFields
} from './src/utils/policyHierarchy';
import {
  buildPagesFromPlainText,
  classifyExtractedModules,
  deduplicateModularExtractions,
  detectDocumentDuplicate,
  formatPagesWithMarkers,
  commitApprovedDraftModules
} from './src/utils/policyIntelligence';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === 'production';
const feedbackFilePath = path.resolve(process.cwd(), 'data', 'feedback.json');
const policiesFilePath = path.resolve(process.cwd(), 'data', 'policies.json');
const deletedPoliciesFilePath = path.resolve(process.cwd(), 'data', 'deleted-policies.json');
const policyDocumentsFilePath = path.resolve(process.cwd(), 'data', 'policy-documents.json');
const uploadsTmpDir = path.resolve(process.cwd(), 'data', 'uploads_tmp');
const adminSessions = new Map<string, number>();
const adminSessionDurationMs = 8 * 60 * 60 * 1000;
let feedbackWriteQueue: Promise<void> = Promise.resolve();
let policyWriteQueue: Promise<void> = Promise.resolve();

interface DeletedPolicy {
  id: string;
  policy: PolicyCategory;
  originalPolicyType: PolicyRole;
  originalPageNumber: number;
  originalIndex: number;
  deletedAt: string;
  deletedProvision?: PolicyProvision;
  parentModuleTitle?: string;
}

function normalizePolicies(policies: PolicyCategory[]): PolicyCategory[] {
  const indexed = policies.map((policy, index) => {
    const hydrated = hydrateCategoryStructure({
      ...policy,
      sourcePageNumber: Number.isFinite(policy.sourcePageNumber)
        ? Number(policy.sourcePageNumber)
        : policy.pageNumber
    });
    return {
      policy: hydrated,
      index
    };
  });
  const normalized: PolicyCategory[] = [];

  for (const policyType of ['consultant', 'employee'] as const) {
    indexed
      .filter(({ policy }) => policy.policyType === policyType)
      .sort((a, b) => a.policy.pageNumber - b.policy.pageNumber || a.index - b.index)
      .forEach(({ policy }, index) => normalized.push({ ...policy, pageNumber: index + 1 }));
  }

  return normalized;
}

function queuePolicyWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = policyWriteQueue.then(operation);
  policyWriteQueue = result.then(() => undefined, () => undefined);
  return result;
}

// ─── Multer: disk-based temp storage for uploaded files ────────────────────
const upload = multer({
  dest: uploadsTmpDir,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB max
  fileFilter: (_req, file, cb) => {
    const allowed = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain'
    ];
    const allowedExt = ['.pdf', '.docx', '.txt'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(file.mimetype) || allowedExt.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF, DOCX, and TXT files are supported.'));
    }
  }
});

// ─── Policy disk persistence helpers ──────────────────────────────────────
async function readPersistedPolicies(): Promise<PolicyCategory[] | null> {
  try {
    const raw = await readFile(policiesFilePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Policy data file must contain an array.');
    return parsed as PolicyCategory[];
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function persistPolicies(policies: PolicyCategory[]): Promise<void> {
  await mkdir(path.dirname(policiesFilePath), { recursive: true });
  await writeFile(policiesFilePath, JSON.stringify(policies, null, 2), 'utf8');
}

async function readDeletedPolicies(): Promise<DeletedPolicy[]> {
  try {
    const raw = await readFile(deletedPoliciesFilePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Deleted policy data file must contain an array.');
    return parsed as DeletedPolicy[];
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function persistDeletedPolicies(policies: DeletedPolicy[]): Promise<void> {
  await mkdir(path.dirname(deletedPoliciesFilePath), { recursive: true });
  await writeFile(deletedPoliciesFilePath, JSON.stringify(policies, null, 2), 'utf8');
}

async function readPolicyDocuments(): Promise<PolicyDocumentRecord[]> {
  try {
    const raw = await readFile(policyDocumentsFilePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Policy documents data file must contain an array.');
    return parsed as PolicyDocumentRecord[];
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function persistPolicyDocuments(documents: PolicyDocumentRecord[]): Promise<void> {
  await mkdir(path.dirname(policyDocumentsFilePath), { recursive: true });
  await writeFile(policyDocumentsFilePath, JSON.stringify(documents, null, 2), 'utf8');
}

// Safe delete of a temp file — suppresses errors so upload flow never breaks
async function safeDeleteTmp(filePath: string): Promise<void> {
  try { await unlink(filePath); } catch { /* ignore */ }
}

type ChatFeedback = {
  id: string;
  role: PolicyRole | 'admin';
  question: string;
  answer: string;
  comment: string;
  rating: 'helpful' | 'not-helpful' | null;
  createdAt: string;
};

const getAdminSession = (req: express.Request) => {
  const sessionCookie = req.headers.cookie
    ?.split(';')
    .map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith('insighte_admin_session='));
  return sessionCookie?.slice('insighte_admin_session='.length);
};

const requireAdminSession = (req: express.Request, res: express.Response) => {
  const session = getAdminSession(req);
  const expiresAt = session ? adminSessions.get(session) : undefined;
  if (!session || !expiresAt || expiresAt <= Date.now()) {
    if (session) adminSessions.delete(session);
    res.status(401).json({ message: 'Administrator sign-in is required.' });
    return false;
  }
  return true;
};

const readChatFeedback = async (): Promise<ChatFeedback[]> => {
  try {
    const file = await readFile(feedbackFilePath, 'utf8');
    const parsed: unknown = JSON.parse(file);
    if (!Array.isArray(parsed)) throw new Error('Feedback data file must contain an array.');
    return parsed as ChatFeedback[];
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
};

app.use(express.json({ limit: '10mb' }));

// In-memory policy storage — seeded from disk on startup, falls back to bundled defaults
let activePolicies: PolicyCategory[] = hydratePolicies([
  ...INITIAL_CONSULTANT_POLICIES,
  ...INITIAL_EMPLOYEE_POLICIES
]);
let deletedPolicies: DeletedPolicy[] = [];
let policyDocuments: PolicyDocumentRecord[] = [];

// Load persisted policies from disk before server starts accepting requests
// Persisted policies replace defaults entirely so admin edits survive restarts
async function loadPersistedPoliciesIntoMemory(): Promise<void> {
  const persisted = await readPersistedPolicies();
  if (persisted !== null) {
    activePolicies = normalizePolicies(persisted);
    console.log(`Loaded ${persisted.length} policies from data/policies.json`);
  } else {
    activePolicies = normalizePolicies(activePolicies);
    console.log(`No persisted policies found — using ${activePolicies.length} built-in defaults`);
  }
  deletedPolicies = await readDeletedPolicies();
  const persistedDocs = await readPolicyDocuments();
  policyDocuments = persistedDocs;
  console.log(`Loaded ${policyDocuments.length} uploaded policy documents from data/policy-documents.json`);
}

// Initialize Gemini SDK with User-Agent telemetry
const apiKey = process.env.GEMINI_API_KEY;
let ai: GoogleGenAI | null = null;
if (apiKey) {
  ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    hasGeminiKey: Boolean(apiKey),
    activePolicyCount: activePolicies.length,
    timestamp: new Date().toISOString()
  });
});

app.get('/api/policies', (_req, res) => {
  res.json({ policies: activePolicies });
});

function hasAdminSession(req: express.Request): boolean {
  const session = getAdminSession(req);
  const expiresAt = session ? adminSessions.get(session) : undefined;
  return Boolean(session && expiresAt && expiresAt > Date.now());
}

app.get('/api/documents', (req, res) => {
  const role = String(req.query.role || 'consultant');
  const employeeId = String(req.query.employeeId || '');
  const canAccessEmployee = hasAdminSession(req) || (role !== 'consultant' && validateEmployeeId(employeeId));

  const builtinDocs = buildBuiltinDocuments(activePolicies);
  const combined = [...policyDocuments, ...builtinDocs];
  const visibleDocs = combined
    .filter(doc => doc.policyType === 'consultant' || canAccessEmployee)
    .map(({ pages: _pages, ...meta }) => meta);

  res.json({ documents: visibleDocs });
});

app.get('/api/documents/:id', (req, res) => {
  const docId = req.params.id;
  const role = String(req.query.role || 'consultant');
  const employeeId = String(req.query.employeeId || '');
  const canAccessEmployee = hasAdminSession(req) || (role !== 'consultant' && validateEmployeeId(employeeId));

  const builtinDocs = buildBuiltinDocuments(activePolicies);
  const doc = policyDocuments.find(d => d.id === docId) || builtinDocs.find(d => d.id === docId);

  if (!doc) {
    return res.status(404).json({ message: 'Policy document not found.' });
  }
  if (doc.policyType === 'employee' && !canAccessEmployee) {
    return res.status(403).json({ message: 'Employee verification or administrator login is required to view this document.' });
  }
  return res.json({ document: doc });
});

// Employee validation endpoint
app.post('/api/employee/verify', (req, res) => {
  const { loginId, password } = req.body;
  const cleanId = (loginId || '').trim().toUpperCase();

  if (!cleanId) {
    return res.status(400).json({ success: false, message: 'Employee ID is required.' });
  }

  const isValidId = validateEmployeeId(cleanId);
  const isValidPw = password === 'emp123' || password === 'insighte123' || password === 'employee' || password === 'password' || (typeof password === 'string' && password.trim().length >= 4);

  if (isValidId && isValidPw) {
    return res.json({
      success: true,
      employeeId: cleanId,
      user: {
        id: cleanId,
        role: 'employee',
        name: `Insighte Staff (${cleanId})`
      }
    });
  }

  if (!isValidId) {
    return res.status(401).json({
      success: false,
      message: 'Invalid Employee ID. Format: INS-EMP-1042 (or use demo ID).'
    });
  }

  return res.status(401).json({
    success: false,
    message: 'Invalid password. (Use demo password: emp123)'
  });
});

// Admin validation endpoint
app.post('/api/admin/verify', (req, res) => {
  const { email, password } = req.body;
  // Standard demo credentials or environment configured
  if (
    (email === 'admin@insighte.in' && (password === 'admin123' || password === 'insighte@2025')) ||
    (email === 'admin' && (password === 'admin' || password === 'admin123'))
  ) {
    const session = randomUUID();
    adminSessions.set(session, Date.now() + adminSessionDurationMs);
    res.setHeader(
      'Set-Cookie',
      `insighte_admin_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${adminSessionDurationMs / 1000}${isProduction ? '; Secure' : ''}`
    );
    return res.json({ success: true, user: { email, role: 'admin', name: 'Insighte Policy Administrator' } });
  }
  return res.status(401).json({ success: false, message: 'Invalid admin credentials. Use admin@insighte.in / admin123' });
});

app.post('/api/admin/logout', (req, res) => {
  const session = getAdminSession(req);
  if (session) adminSessions.delete(session);
  res.setHeader(
    'Set-Cookie',
    `insighte_admin_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${isProduction ? '; Secure' : ''}`
  );
  return res.json({ success: true });
});

app.post('/api/feedback', async (req, res) => {
  const { role, question, answer, comment, rating } = req.body ?? {};
  if (!['consultant', 'employee', 'admin'].includes(role)) {
    return res.status(400).json({ message: 'A valid policy role is required.' });
  }
  if (typeof question !== 'string' || !question.trim() || question.length > 5000) {
    return res.status(400).json({ message: 'The question is required and must be under 5,000 characters.' });
  }
  if (typeof answer !== 'string' || !answer.trim() || answer.length > 15000) {
    return res.status(400).json({ message: 'The answer is required and must be under 15,000 characters.' });
  }
  if (typeof comment !== 'string' || !comment.trim() || comment.length > 1000) {
    return res.status(400).json({ message: 'Feedback is required and must be under 1,000 characters.' });
  }
  if (rating !== null && rating !== undefined && rating !== 'helpful' && rating !== 'not-helpful') {
    return res.status(400).json({ message: 'Feedback rating is invalid.' });
  }

  const feedback: ChatFeedback = {
    id: randomUUID(),
    role,
    question: question.trim(),
    answer: answer.trim(),
    comment: comment.trim(),
    rating: rating ?? null,
    createdAt: new Date().toISOString()
  };

  const write = feedbackWriteQueue.then(async () => {
    const existingFeedback = await readChatFeedback();
    await mkdir(path.dirname(feedbackFilePath), { recursive: true });
    await writeFile(feedbackFilePath, JSON.stringify([...existingFeedback, feedback], null, 2), 'utf8');
  });
  feedbackWriteQueue = write.catch(error => {
    console.error('Could not save chatbot feedback:', error);
  });

  try {
    await write;
    return res.status(201).json({ success: true });
  } catch {
    return res.status(500).json({ message: 'Could not save feedback. Please try again later.' });
  }
});

app.get('/api/admin/feedback', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  try {
    await feedbackWriteQueue;
    return res.json({ feedback: await readChatFeedback() });
  } catch (error) {
    console.error('Could not read chatbot feedback:', error);
    return res.status(500).json({ message: 'Could not load chatbot feedback.' });
  }
});

app.post('/api/admin/feedback/delete', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  const { ids } = req.body ?? {};
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ message: 'Please select at least one feedback item to delete.' });
  }
  try {
    let updatedFeedback: ChatFeedback[] = [];
    const write = feedbackWriteQueue.then(async () => {
      const existing = await readChatFeedback();
      updatedFeedback = existing.filter(item => !ids.includes(item.id));
      await mkdir(path.dirname(feedbackFilePath), { recursive: true });
      await writeFile(feedbackFilePath, JSON.stringify(updatedFeedback, null, 2), 'utf8');
    });
    feedbackWriteQueue = write.catch(error => {
      console.error('Could not delete chatbot feedback:', error);
    });
    await write;
    return res.json({ success: true, feedback: updatedFeedback });
  } catch (error) {
    console.error('Could not delete chatbot feedback:', error);
    return res.status(500).json({ message: 'Could not delete chatbot feedback.' });
  }
});

const developerRequestsFilePath = path.resolve(process.cwd(), 'data', 'developer-requests.json');

app.post('/api/admin/feedback/send-to-developers', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  const { items, developer } = req.body ?? {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ message: 'Please select at least one feedback item to send.' });
  }
  if (!developer || typeof developer.name !== 'string' || !developer.name.trim()) {
    return res.status(400).json({ message: 'Developer name is required.' });
  }
  try {
    let existing: unknown[] = [];
    try {
      const raw = await readFile(developerRequestsFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) existing = parsed;
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
    const batch = {
      id: randomUUID(),
      sentAt: new Date().toISOString(),
      count: items.length,
      developer: {
        name: developer.name.trim(),
        contact: typeof developer.contact === 'string' ? developer.contact.trim() : '',
        email: typeof developer.email === 'string' ? developer.email.trim() : '',
        link: typeof developer.link === 'string' ? developer.link.trim() : ''
      },
      items
    };
    await mkdir(path.dirname(developerRequestsFilePath), { recursive: true });
    await writeFile(developerRequestsFilePath, JSON.stringify([...existing, batch], null, 2), 'utf8');
    return res.status(201).json({ success: true, id: batch.id, count: items.length });
  } catch (error) {
    console.error('Could not send feedback to developers:', error);
    return res.status(500).json({ message: 'Could not send feedback to developers.' });
  }
});

// Sync updated policies from Admin — also persists to disk
app.post('/api/policies/sync', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  const { policies } = req.body;
  if (!Array.isArray(policies) || policies.some((policy: PolicyCategory) =>
    !policy || typeof policy.id !== 'string' || typeof policy.title !== 'string' ||
    (policy.policyType !== 'consultant' && policy.policyType !== 'employee') ||
    typeof policy.pageNumber !== 'number'
  )) {
    return res.status(400).json({ success: false, message: 'Invalid policies payload.' });
  }

  try {
    await queuePolicyWrite(async () => {
      const normalized = normalizePolicies(policies);
      await persistPolicies(normalized);
      activePolicies = normalized;
    });
    return res.json({ success: true, count: activePolicies.length, policies: activePolicies });
  } catch (error) {
    console.error('Could not persist policies to disk:', error);
    return res.status(500).json({ success: false, message: 'Could not save policies.' });
  }
});

app.get('/api/admin/deleted-policies', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  try {
    return res.json({ deletedPolicies });
  } catch (error) {
    console.error('Could not load deleted policies:', error);
    return res.status(500).json({ message: 'Could not load the Recycle Bin.' });
  }
});

app.post('/api/admin/policies/delete', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== 'string')) {
    return res.status(400).json({ message: 'Select at least one policy to delete.' });
  }

  try {
    await queuePolicyWrite(async () => {
      const selectedIds = new Set<string>(ids);
      const removed = activePolicies.filter(policy => selectedIds.has(policy.id));
      if (removed.length !== selectedIds.size) throw new Error('One or more selected policies no longer exist.');

      const nextDeleted = [
        ...deletedPolicies,
        ...removed.map(policy => ({
          id: policy.id,
          policy,
          originalPolicyType: policy.policyType,
          originalPageNumber: policy.sourcePageNumber ?? policy.pageNumber,
          originalIndex: activePolicies
            .filter(candidate => candidate.policyType === policy.policyType)
            .sort((a, b) => a.pageNumber - b.pageNumber)
            .findIndex(candidate => candidate.id === policy.id),
          deletedAt: new Date().toISOString()
        }))
      ];
      const nextActive = normalizePolicies(activePolicies.filter(policy => !selectedIds.has(policy.id)));
      await Promise.all([persistPolicies(nextActive), persistDeletedPolicies(nextDeleted)]);
      activePolicies = nextActive;
      deletedPolicies = nextDeleted;
    });
    return res.json({ success: true, policies: activePolicies, deletedPolicies });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not delete policies.';
    console.error('Could not move policies to Recycle Bin:', error);
    return res.status(message.includes('no longer exist') ? 409 : 500).json({ message });
  }
});

app.post('/api/admin/deleted-policies/restore', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== 'string')) {
    return res.status(400).json({ message: 'Select at least one deleted policy to restore.' });
  }

  try {
    await queuePolicyWrite(async () => {
      const selectedIds = new Set<string>(ids);
      const restoring = deletedPolicies.filter(entry => selectedIds.has(entry.id));
      if (restoring.length !== selectedIds.size) throw new Error('One or more selected policies are no longer in the Recycle Bin.');
      if (restoring.some(entry => activePolicies.some(policy => policy.id === entry.id))) {
        throw new Error('A selected policy already exists in its policy book and cannot be restored twice.');
      }

      const nextActive = [...activePolicies];
      for (const policyType of ['consultant', 'employee'] as const) {
        const group = restoring
          .filter(entry => entry.originalPolicyType === policyType)
          .sort((a, b) => a.originalIndex - b.originalIndex);
        for (const entry of group) {
          if (entry.deletedProvision) {
            const prov = entry.deletedProvision;
            const duplicateProv = nextActive.some(mod =>
              (mod.subtopics || []).some(sub => sub.provisions.some(p => p.id === prov.id))
            );
            if (duplicateProv) {
              throw new Error('A selected provision already exists in its policy book and cannot be restored twice.');
            }
            const parentIdx = nextActive.findIndex(mod => mod.id === entry.policy.id && mod.policyType === policyType);
            if (parentIdx >= 0) {
              const parentMod = hydrateCategoryStructure(nextActive[parentIdx]);
              const subtopics = (parentMod.subtopics || []).map(s => ({ ...s, provisions: [...s.provisions] }));
              let targetSub = subtopics.find(s => s.id === prov.subtopicId || s.title.toLowerCase() === prov.subtopicTitle.toLowerCase());
              if (!targetSub) {
                targetSub = {
                  id: prov.subtopicId || `${parentMod.id}__sub_${subtopics.length + 1}`,
                  moduleId: parentMod.id,
                  title: prov.subtopicTitle || entry.policy.title,
                  sourcePageNumber: prov.sourcePageNumber,
                  provisions: []
                };
                subtopics.push(targetSub);
              }
              targetSub.provisions.push({ ...prov, parentModuleId: parentMod.id, parentModuleTitle: parentMod.title });
              nextActive[parentIdx] = rebuildCategoryDerivedFields({ ...parentMod, subtopics });
              continue;
            }
          }

          const positions = nextActive
            .map((policy, index) => ({ policy, index }))
            .filter(({ policy }) => policy.policyType === policyType);
          const firstOtherBookIndex = nextActive.findIndex(policy => policy.policyType !== policyType);
          const insertionBoundary = firstOtherBookIndex >= 0 ? firstOtherBookIndex : nextActive.length;
          const insertAt = positions[Math.min(entry.originalIndex, positions.length)]?.index
            ?? (positions.length ? positions[positions.length - 1].index + 1 : insertionBoundary);
          nextActive.splice(insertAt, 0, {
            ...entry.policy,
            policyType,
            sourcePageNumber: entry.originalPageNumber
          });
        }
      }

      const normalized = normalizePolicies(nextActive);
      const nextDeleted = deletedPolicies.filter(entry => !selectedIds.has(entry.id));
      await Promise.all([persistPolicies(normalized), persistDeletedPolicies(nextDeleted)]);
      activePolicies = normalized;
      deletedPolicies = nextDeleted;
    });
    return res.json({ success: true, policies: activePolicies, deletedPolicies });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not restore policies.';
    console.error('Could not restore policies from Recycle Bin:', error);
    return res.status(message.includes('cannot be restored') || message.includes('no longer') ? 409 : 500).json({ message });
  }
});

app.post('/api/admin/deleted-policies/permanent-delete', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== 'string')) {
    return res.status(400).json({ message: 'Select at least one deleted policy to permanently delete.' });
  }
  try {
    await queuePolicyWrite(async () => {
      const selectedIds = new Set<string>(ids);
      const nextDeleted = deletedPolicies.filter(entry => !selectedIds.has(entry.id));
      if (deletedPolicies.length - nextDeleted.length !== selectedIds.size) {
        throw new Error('One or more selected policies are no longer in the Recycle Bin.');
      }
      await persistDeletedPolicies(nextDeleted);
      deletedPolicies = nextDeleted;
    });
    return res.json({ success: true, deletedPolicies });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not permanently delete policies.';
    console.error('Could not permanently delete policies:', error);
    return res.status(409).json({ message });
  }
});

app.post('/api/admin/deleted-policies/empty', async (req, res) => {
  if (!requireAdminSession(req, res)) return;
  try {
    await queuePolicyWrite(async () => {
      await persistDeletedPolicies([]);
      deletedPolicies = [];
    });
    return res.json({ success: true, deletedPolicies });
  } catch (error) {
    console.error('Could not empty Recycle Bin:', error);
    return res.status(500).json({ message: 'Could not empty the Recycle Bin.' });
  }
});

// ─── Upload: extract text from PDF / DOCX / TXT ───────────────────────────
app.post('/api/admin/upload-policy', upload.single('file'), async (req, res) => {
  if (!requireAdminSession(req, res)) return;

  const file = req.file;
  if (!file) {
    return res.status(400).json({ success: false, message: 'No file received. Please attach a PDF, DOCX, or TXT file.' });
  }

  const ext = path.extname(file.originalname).toLowerCase();
  let extractedText = '';
  let pages: DocumentPage[] = [];

  try {
    if (ext === '.pdf') {
      // Dynamic import supporting both pdf-parse v2+ (PDFParse class) and v1 (function)
      const pdfModule: any = await import('pdf-parse');
      const buffer = await readFile(file.path);
      if (typeof pdfModule.PDFParse === 'function') {
        const parser = new pdfModule.PDFParse({ data: buffer });
        const result = await parser.getText();
        if (Array.isArray(result?.pages) && result.pages.length > 0) {
          pages = result.pages
            .map((p: any, idx: number) => ({
              pageNumber: typeof p?.num === 'number' && p.num > 0 ? p.num : idx + 1,
              text: String(p?.text || '').trim()
            }))
            .filter((p: DocumentPage) => p.text.length > 0);
        }
        extractedText = (result?.text || '').trim() || pages.map(p => p.text).join('\n\n');
        if (typeof parser.destroy === 'function') {
          await parser.destroy();
        }
      } else {
        const parseFn = pdfModule.default || pdfModule;
        const result = await parseFn(buffer);
        extractedText = (result?.text || '').trim();
      }
      if (!extractedText) {
        await safeDeleteTmp(file.path);
        return res.status(422).json({
          success: false,
          message: 'This PDF appears to be scanned (image-only) and contains no extractable text. Please use a text-based PDF.'
        });
      }
      if (pages.length === 0) {
        pages = buildPagesFromPlainText(extractedText);
      }
    } else if (ext === '.docx') {
      const mammoth = await import('mammoth');
      const result = await mammoth.extractRawText({ path: file.path });
      extractedText = result.value.trim();
      if (!extractedText) {
        await safeDeleteTmp(file.path);
        return res.status(422).json({ success: false, message: 'Could not extract text from this DOCX file. It may be empty or protected.' });
      }
      pages = buildPagesFromPlainText(extractedText);
    } else if (ext === '.txt') {
      extractedText = (await readFile(file.path, 'utf8')).trim();
      if (!extractedText) {
        await safeDeleteTmp(file.path);
        return res.status(422).json({ success: false, message: 'The uploaded text file is empty.' });
      }
      pages = buildPagesFromPlainText(extractedText);
    } else {
      await safeDeleteTmp(file.path);
      return res.status(400).json({ success: false, message: 'Unsupported file type. Please upload a PDF, DOCX, or TXT file.' });
    }

    // Clean up temp file immediately after successful extraction
    await safeDeleteTmp(file.path);

    return res.json({
      success: true,
      fileName: file.originalname,
      wordCount: extractedText.split(/\s+/).filter(Boolean).length,
      charCount: extractedText.length,
      pageCount: pages.length,
      pages,
      contentHash: computeFingerprint(extractedText),
      normalizedHash: computeFingerprint(normalizePolicyText(extractedText)),
      text: extractedText
    });
  } catch (err: any) {
    await safeDeleteTmp(file.path);
    console.error('Text extraction error:', err);
    return res.status(500).json({ success: false, message: `Text extraction failed: ${err?.message || 'Unknown error'}` });
  }
});

// ─── Helpers: Smart Document Chunking & Category Deduplication ─────────────
function splitTextIntoChunks(text: string, chunkSize = 85000, overlap = 3000): string[] {
  if (text.length <= chunkSize) return [text];

  const chunks: string[] = [];
  let startIndex = 0;

  while (startIndex < text.length) {
    let endIndex = startIndex + chunkSize;

    if (endIndex >= text.length) {
      const lastChunk = text.slice(startIndex).trim();
      if (lastChunk) chunks.push(lastChunk);
      break;
    }

    // Attempt to break at a natural paragraph boundary within the last 20% of the chunk
    const searchWindowStart = Math.max(startIndex, endIndex - Math.floor(chunkSize * 0.2));
    const paragraphBreak = text.lastIndexOf('\n\n', endIndex);

    if (paragraphBreak > searchWindowStart) {
      endIndex = paragraphBreak + 2;
    } else {
      const lineBreak = text.lastIndexOf('\n', endIndex);
      if (lineBreak > searchWindowStart) {
        endIndex = lineBreak + 1;
      } else {
        const spaceBreak = text.lastIndexOf(' ', endIndex);
        if (spaceBreak > searchWindowStart) {
          endIndex = spaceBreak + 1;
        }
      }
    }

    const chunk = text.slice(startIndex, endIndex).trim();
    if (chunk) chunks.push(chunk);

    const nextStart = endIndex - overlap;
    startIndex = nextStart > startIndex ? nextStart : endIndex;
  }

  return chunks;
}

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\b(policy|handbook|guidelines|guideline|protocol|protocols|section|rules|rule)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function areTitlesSimilar(titleA: string, titleB: string): boolean {
  const normA = normalizeTitle(titleA);
  const normB = normalizeTitle(titleB);

  if (!normA || !normB) return false;
  if (normA === normB) return true;

  // Substring containment only for multi-word phrases (at least 2 words) to prevent false single-word matches
  const wordsListA = normA.split(/\s+/).filter(w => w.length > 1);
  const wordsListB = normB.split(/\s+/).filter(w => w.length > 1);

  if (wordsListA.length >= 2 && wordsListB.length >= 2) {
    if (normA.includes(normB) || normB.includes(normA)) {
      return true;
    }
  }

  // Token set overlap (Jaccard similarity)
  const wordsA = new Set(normA.split(/\s+/).filter(w => w.length > 2));
  const wordsB = new Set(normB.split(/\s+/).filter(w => w.length > 2));
  if (wordsA.size === 0 || wordsB.size === 0) return false;

  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }
  const union = new Set([...wordsA, ...wordsB]).size;
  return (intersection / union) >= 0.75;
}

function mergeCategories(existing: any, incoming: any): any {
  const title = incoming.title && incoming.title.length > existing.title.length ? incoming.title : existing.title;
  const summary = (incoming.summary?.length || 0) > (existing.summary?.length || 0)
    ? incoming.summary
    : existing.summary;

  let content = existing.content || '';
  const incomingContent = incoming.content || '';
  if (!content.includes(incomingContent) && !incomingContent.includes(content)) {
    content = `${content}\n\n${incomingContent}`.trim();
  } else if (incomingContent.length > content.length) {
    content = incomingContent;
  }

  const keywordsSet = new Set<string>();
  if (Array.isArray(existing.keywords)) {
    existing.keywords.forEach((k: any) => keywordsSet.add(String(k).toLowerCase().trim()));
  }
  if (Array.isArray(incoming.keywords)) {
    incoming.keywords.forEach((k: any) => keywordsSet.add(String(k).toLowerCase().trim()));
  }
  const keywords = Array.from(keywordsSet).filter(Boolean);

  const confidence = Math.max(
    typeof existing.confidence === 'number' ? existing.confidence : 0.8,
    typeof incoming.confidence === 'number' ? incoming.confidence : 0.8
  );

  const pageNumber = Math.min(
    typeof existing.pageNumber === 'number' && existing.pageNumber > 0 ? existing.pageNumber : 1,
    typeof incoming.pageNumber === 'number' && incoming.pageNumber > 0 ? incoming.pageNumber : 1
  );

  return {
    ...existing,
    title,
    summary,
    content,
    keywords,
    confidence,
    pageNumber
  };
}

function deduplicateCategories(rawCategories: any[]): any[] {
  const merged: any[] = [];

  for (const cat of rawCategories) {
    if (!cat || typeof cat.title !== 'string' || typeof cat.content !== 'string') continue;
    if (!cat.title.trim() || !cat.content.trim()) continue;

    const existingIndex = merged.findIndex(m => areTitlesSimilar(m.title, cat.title));
    if (existingIndex >= 0) {
      merged[existingIndex] = mergeCategories(merged[existingIndex], cat);
    } else {
      merged.push({ ...cat });
    }
  }

  return merged;
}

function extractJsonFromModelResponse(text: string): any {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {}

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {}
  }

  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
    try {
      return JSON.parse(trimmed.slice(firstBracket, lastBracket + 1));
    } catch {}
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    } catch {}
  }

  throw new Error('Could not parse valid JSON array from model output');
}

let isDocumentAnalysisInProgress = false;

function isGeminiQuotaError(err: any): boolean {
  if (!err) return false;
  const status = err.status || err.statusCode || err.code || err.response?.status || err.error?.code || err.error?.status;
  if (status === 429 || status === '429' || status === 'RESOURCE_EXHAUSTED') return true;
  const msg = (String(err.message || '') + ' ' + String(err.stack || '') + ' ' + String(err)).toLowerCase();
  if (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('exhausted')
  ) {
    return true;
  }
  try {
    const serialized = JSON.stringify(err).toLowerCase();
    return (
      serialized.includes('429') ||
      serialized.includes('resource_exhausted') ||
      serialized.includes('quota')
    );
  } catch {}
  return false;
}

// ─── Analyze: send extracted text to Gemini → return modular hierarchy + diff ─
app.post('/api/admin/analyze-policy', async (req, res) => {
  if (!requireAdminSession(req, res)) return;

  if (!ai) {
    return res.status(503).json({ success: false, message: 'Gemini API is not configured. Please set GEMINI_API_KEY in your .env file.' });
  }

  // Prevent duplicate concurrent analysis submissions
  if (isDocumentAnalysisInProgress) {
    return res.status(409).json({
      success: false,
      message: 'A document analysis is already in progress. Please wait for it to complete.'
    });
  }

  const {
    text,
    pages,
    fileName,
    policyType
  }: {
    text: string;
    pages?: DocumentPage[];
    fileName?: string;
    policyType: 'consultant' | 'employee';
  } = req.body;

  if (!text || typeof text !== 'string' || text.trim().length < 50) {
    return res.status(400).json({ success: false, message: 'Extracted text is too short to analyze.' });
  }
  if (policyType !== 'consultant' && policyType !== 'employee') {
    return res.status(400).json({ success: false, message: 'policyType must be "consultant" or "employee".' });
  }

  const docFileName = (typeof fileName === 'string' && fileName.trim()) ? fileName.trim() : 'Uploaded Policy Document';
  const documentId = `doc-${policyType}-${Date.now()}`;
  const normalizedPages = Array.isArray(pages) && pages.length > 0 ? pages : buildPagesFromPlainText(text.trim());
  const documentDuplicate = detectDocumentDuplicate(text.trim(), policyType, docFileName, policyDocuments, activePolicies);

  // Fast deterministic path for exact document duplicates with active modules
  if (documentDuplicate.status === 'exact_duplicate' && documentDuplicate.matchedDocumentId) {
    const matchedModules = activePolicies
      .filter(p => p.policyType === policyType && p.documentId === documentDuplicate.matchedDocumentId)
      .map(hydrateCategoryStructure);

    if (matchedModules.length > 0) {
      let duplicateCount = 0;
      let totalSubtopics = 0;
      const draftModules: DraftPolicyModule[] = matchedModules.map(mod => {
        const subtopics = (mod.subtopics || []).map(sub => {
          totalSubtopics++;
          return {
            id: `dup-sub-${sub.id}`,
            code: sub.code,
            title: sub.title,
            summary: sub.summary,
            sourcePageNumber: sub.sourcePageNumber ?? mod.sourcePageNumber ?? mod.pageNumber,
            provisions: sub.provisions.map(prov => {
              duplicateCount++;
              return {
                id: `dup-prov-${prov.id}`,
                title: prov.title,
                content: prov.content,
                conditions: [...prov.conditions],
                eligibilityRequirements: [...prov.eligibilityRequirements],
                exceptions: [...prov.exceptions],
                keywords: [...prov.keywords],
                sourcePageNumber: prov.sourcePageNumber,
                pageNumbers: prov.pageNumbers,
                sourceReference: prov.sourceReference,
                ambiguityFlag: prov.ambiguityFlag,
                confidence: 1,
                approved: false,
                edited: false,
                matchStatus: 'exact_duplicate' as const,
                similarityScore: 1,
                matchedProvisionId: prov.id,
                matchedModuleId: mod.id,
                matchedSubtopicId: sub.id,
                previousProvision: prov
              };
            })
          };
        });
        return {
          id: `dup-mod-${mod.id}`,
          title: mod.title,
          categoryName: mod.categoryName || mod.title,
          policyType,
          pageNumber: mod.sourcePageNumber ?? mod.pageNumber,
          summary: mod.summary,
          keywords: mod.keywords,
          confidence: 1,
          matchStatus: 'exact_duplicate' as const,
          matchedModuleId: mod.id,
          subtopics
        };
      });

      return res.json({
        success: true,
        documentId: documentDuplicate.matchedDocumentId,
        fileName: docFileName,
        pages: normalizedPages,
        documentDuplicate,
        draftModules,
        stats: {
          totalModules: draftModules.length,
          totalSubtopics,
          totalProvisions: duplicateCount,
          newCount: 0,
          duplicateCount,
          modifiedCount: 0,
          conflictCount: 0
        },
        drafts: [],
        wasTruncated: false,
        totalChunks: 0,
        processedChunks: 0
      });
    }
  }

  isDocumentAnalysisInProgress = true;
  try {
    // Annotate pages so Gemini sees exact original page numbers in every chunk
    const annotatedText = formatPagesWithMarkers(normalizedPages) || text.trim();
    const rawChunks = splitTextIntoChunks(annotatedText, 60000, 2500);
    // Ensure chunks that start mid-page retain the last known page marker header
    const pageRegex = /--- \[ORIGINAL PAGE (\d+)\] ---/g;
    let lastSeenPage = 1;
    const chunks = rawChunks.map(chunk => {
      const startsWithMarker = chunk.trimStart().startsWith('--- [ORIGINAL PAGE');
      const chunkWithHeader = startsWithMarker
        ? chunk
        : `--- [ORIGINAL PAGE ${lastSeenPage} (continued)] ---\n${chunk}`;
      let m: RegExpExecArray | null;
      while ((m = pageRegex.exec(chunk)) !== null) {
        const p = parseInt(m[1], 10);
        if (Number.isFinite(p) && p > 0) lastSeenPage = p;
      }
      return chunkWithHeader;
    });

    const allRawModules: any[] = [];
    let failedChunks = 0;
    const chunkErrors: string[] = [];
    let quotaExceeded = false;
    let quotaErrorMessage = '';

    const analysisConcurrency = 2;
    for (let batchStart = 0; batchStart < chunks.length; batchStart += analysisConcurrency) {
      const batchResults: { moduleList: any[]; error: any | null }[] = await Promise.all(
        chunks.slice(batchStart, batchStart + analysisConcurrency).map(async (chunk, offset) => {
          const i = batchStart + offset;
          const partHeader = chunks.length > 1 ? ` (Part ${i + 1} of ${chunks.length})` : '';

          const analysisPrompt = `You are an expert HR & Legal Policy Analyst for "Insighte" (Child Development & Inclusive Education).

Your task: Perform DEEP, COMPLETE MODULAR POLICY EXTRACTION on the following ${policyType.toUpperCase()} policy document text${partHeader}.
DO NOT merely summarize the document. Transform EVERY rule, clause, condition, procedure, eligibility requirement, deadline, numerical limit, and exception into a structured hierarchical knowledge base.

Hierarchy to extract:
Parent Policy Module -> Subtopics -> Individual Policy Provisions

Return a JSON array of Parent Policy Modules. Each module object MUST have:
- "title": string — concise parent policy module name discovered from the document (e.g., "Carry Forward Policy", "Leave Encashment Policy")
- "categoryName": string — broad domain category (e.g., "Leave Management", "Conduct & Safeguarding", "Compensation")
- "pageNumber": number — first original page number where this module appears (from the "--- [ORIGINAL PAGE N] ---" markers)
- "summary": string — 1-2 sentence scope of this parent module
- "keywords": string[] — 4 to 8 lowercase search keywords
- "confidence": number — 0.0 to 1.0
- "subtopics": array of subtopic objects, each having:
  - "code": string — hierarchical number such as "1.1", "1.2", etc.
  - "title": string — clear subtopic title (e.g., "Eligibility for Carry Forward", "Carry Forward Limits")
  - "summary": string — brief 1-sentence description of the subtopic
  - "sourcePageNumber": number — exact original page number from "--- [ORIGINAL PAGE N] ---"
  - "provisions": array of individual policy provision objects, each having:
    - "title": string — specific rule/provision title
    - "content": string — detailed, faithful explanation of the rule preserving original terminology, exact numbers, timelines, approvals, and obligations
    - "conditions": string[] — explicit prerequisites, timelines, approval conditions, or procedural requirements (empty array [] if none)
    - "eligibilityRequirements": string[] — who this applies to or qualification criteria (empty array [] if none)
    - "exceptions": string[] — explicit exceptions, exemptions, or exclusions (empty array [] if none)
    - "keywords": string[] — 3 to 6 specific lowercase keywords
    - "sourcePageNumber": number — exact original page number where this provision appears
    - "pageNumbers": number[] — all original page numbers if the provision spans multiple pages
    - "ambiguityFlag": string — if wording in the source is ambiguous, incomplete, or contradictory, explain briefly; otherwise ""
    - "confidence": number — 0.0 to 1.0

Strict rules:
1. Dynamically discover the actual modules, subtopics, and provisions from the document. Never invent rules or hardcode missing topics.
2. Do not merge unrelated rules together, and do not omit small but important clauses, numerical thresholds, or deadlines.
3. Preserve exact original page numbers from the "--- [ORIGINAL PAGE N] ---" markers.
4. Return ONLY a valid JSON array — no prose, no markdown fences, no extra text.
5. If this chunk contains only cover/TOC/filler with zero policy provisions, return [].

DOCUMENT TEXT:
${chunk}`;

          try {
            console.log(`[Policy AI] Modular analysis section ${i + 1}/${chunks.length} (${chunk.length} chars)...`);
            const chunkStart = Date.now();
            let rawJson = '';

            try {
              const geminiResponse = await ai.models.generateContent({
                model: 'gemini-3.5-flash-lite',
                contents: analysisPrompt,
                config: {
                  temperature: 0.1,
                  responseMimeType: 'application/json'
                }
              });
              rawJson = (geminiResponse.text || '').trim();
            } catch (liteErr: any) {
              if (isGeminiQuotaError(liteErr)) throw liteErr;
              console.warn(`[Policy AI] Fast model unavailable on section ${i + 1}, retrying with gemini-3.8-flash (low thinking):`, liteErr?.message || liteErr);
              const fallbackResponse = await ai.models.generateContent({
                model: 'gemini-3.8-flash',
                contents: analysisPrompt,
                config: {
                  temperature: 0.1,
                  responseMimeType: 'application/json',
                  thinkingConfig: {
                    thinkingLevel: 'low' as any
                  }
                }
              });
              rawJson = (fallbackResponse.text || '').trim();
            }

            const parsed = extractJsonFromModelResponse(rawJson);

            let moduleList: any[] = [];
            if (Array.isArray(parsed)) {
              moduleList = parsed;
            } else if (parsed && typeof parsed === 'object') {
              const arrayVal = Object.values(parsed).find(v => Array.isArray(v));
              if (Array.isArray(arrayVal)) {
                moduleList = arrayVal;
              }
            }

            const elapsedSec = ((Date.now() - chunkStart) / 1000).toFixed(1);
            console.log(`[Policy AI] Section ${i + 1}/${chunks.length} extracted ${moduleList.length} parent modules in ${elapsedSec}s.`);
            return { moduleList, error: null };
          } catch (err: any) {
            console.error(`[Policy AI] Error on chunk ${i + 1}/${chunks.length}:`, err);
            return { moduleList: [], error: err };
          }
        })
      );

      for (let offset = 0; offset < batchResults.length; offset++) {
        const result = batchResults[offset];
        if (result.error) {
          if (isGeminiQuotaError(result.error)) {
            console.warn('[Policy AI] Quota exhausted (429/RESOURCE_EXHAUSTED). No further sections will be started.');
            quotaExceeded = true;
            quotaErrorMessage = 'Gemini API quota has been exhausted (HTTP 429 / RESOURCE_EXHAUSTED). Document analysis has been stopped immediately to avoid exceeding rate limits. Please wait for your Gemini quota to reset before retrying.';
            break;
          }
          failedChunks++;
          chunkErrors.push(result.error?.message || `Chunk ${batchStart + offset + 1} failed`);
        } else if (result.moduleList.length > 0) {
          allRawModules.push(...result.moduleList);
        }
      }

      if (quotaExceeded) break;
    }

    if (quotaExceeded) {
      return res.status(429).json({
        success: false,
        isQuotaExceeded: true,
        message: quotaErrorMessage
      });
    }

    if (allRawModules.length === 0) {
      if (failedChunks > 0) {
        return res.status(500).json({
          success: false,
          message: `AI analysis failed: ${chunkErrors[0] || 'Unable to process document sections.'}`
        });
      }
      return res.status(422).json({
        success: false,
        message: 'The AI could not identify any policy modules or provisions in this document. Please check the extracted text and try again.'
      });
    }

    // Deduplicate modules, subtopics, and identical provisions across chunks
    const deduplicatedModules = deduplicateModularExtractions(allRawModules);
    const { modules: draftModules, stats } = classifyExtractedModules(
      deduplicatedModules,
      policyType,
      docFileName,
      documentId,
      activePolicies
    );

    if (draftModules.length === 0) {
      return res.status(422).json({
        success: false,
        message: 'The AI could not identify any valid policy provisions in this document. Please check the extracted text and try again.'
      });
    }

    // Backward-compatible flat drafts projection for any legacy callers
    const now = new Date().toISOString().slice(0, 10);
    const drafts = draftModules.map(mod => ({
      id: mod.id,
      title: mod.title,
      policyType,
      pageNumber: mod.pageNumber,
      summary: mod.summary,
      content: mod.subtopics
        .map(s => `${s.code ? `${s.code} ` : ''}${s.title}\n${s.provisions.map(p => `${p.title}: ${p.content}`).join('\n')}`)
        .join('\n\n'),
      keywords: mod.keywords,
      lastUpdated: now,
      confidence: mod.confidence ?? 0.88,
      approved: false,
      edited: false
    }));

    const wasTruncated = failedChunks > 0;
    const warning = failedChunks > 0
      ? `Document analysis was partially incomplete: ${failedChunks} of ${chunks.length} sections encountered an error during analysis. The modules below represent the sections successfully analyzed.`
      : undefined;

    return res.json({
      success: true,
      documentId,
      fileName: docFileName,
      pages: normalizedPages,
      documentDuplicate,
      draftModules,
      stats,
      drafts,
      wasTruncated,
      warning,
      totalChunks: chunks.length,
      processedChunks: chunks.length - failedChunks
    });
  } finally {
    isDocumentAnalysisInProgress = false;
  }
});

// ─── Commit approved modular extractions & record source document ──────────
app.post('/api/admin/commit-modular-policies', async (req, res) => {
  if (!requireAdminSession(req, res)) return;

  const {
    documentId,
    fileName,
    policyType,
    text,
    pages,
    draftModules
  }: {
    documentId?: string;
    fileName: string;
    policyType: PolicyRole;
    text: string;
    pages?: DocumentPage[];
    draftModules: DraftPolicyModule[];
  } = req.body ?? {};

  if (!fileName || typeof text !== 'string' || !Array.isArray(draftModules) || (policyType !== 'consultant' && policyType !== 'employee')) {
    return res.status(400).json({ success: false, message: 'Invalid modular commit payload.' });
  }

  try {
    let addedCount = 0;
    let updatedCount = 0;

    await queuePolicyWrite(async () => {
      const nowIso = new Date().toISOString();
      const docPages = Array.isArray(pages) && pages.length > 0 ? pages : buildPagesFromPlainText(text);
      const docId = documentId && documentId.trim() ? documentId.trim() : `doc-${policyType}-${Date.now()}`;

      const docRecord: PolicyDocumentRecord = {
        id: docId,
        fileName: fileName.trim(),
        policyType,
        contentHash: computeFingerprint(text.trim()),
        normalizedHash: computeFingerprint(normalizePolicyText(text)),
        wordCount: text.split(/\s+/).filter(Boolean).length,
        charCount: text.length,
        pageCount: docPages.length,
        pages: docPages,
        uploadedAt: nowIso,
        lastAnalyzedAt: nowIso,
        moduleIds: []
      };

      const committed = commitApprovedDraftModules(activePolicies, draftModules, docRecord);
      addedCount = committed.addedCount;
      updatedCount = committed.updatedCount;
      docRecord.moduleIds = committed.linkedModuleIds;

      const normalized = normalizePolicies(committed.updatedPolicies);

      // Update or append document record if anything was added/updated
      const existingDocIdx = policyDocuments.findIndex(d => d.id === docRecord.id);
      const nextDocs = [...policyDocuments];
      if (addedCount > 0 || updatedCount > 0) {
        if (existingDocIdx >= 0) {
          nextDocs[existingDocIdx] = {
            ...nextDocs[existingDocIdx],
            ...docRecord,
            moduleIds: Array.from(new Set([...nextDocs[existingDocIdx].moduleIds, ...docRecord.moduleIds]))
          };
        } else {
          nextDocs.push(docRecord);
        }
      }

      await Promise.all([persistPolicies(normalized), persistPolicyDocuments(nextDocs)]);
      activePolicies = normalized;
      policyDocuments = nextDocs;
    });

    return res.json({
      success: true,
      policies: activePolicies,
      addedCount,
      updatedCount
    });
  } catch (error) {
    console.error('Could not commit modular policies:', error);
    return res.status(500).json({ success: false, message: 'Failed to save modular policies.' });
  }
});

// ─── Update a single provision with version history tracking ───────────────
app.post('/api/admin/provisions/update', async (req, res) => {
  if (!requireAdminSession(req, res)) return;

  const {
    moduleId,
    subtopicId,
    provisionId,
    updates
  }: {
    moduleId: string;
    subtopicId: string;
    provisionId: string;
    updates: Partial<PolicyProvision> & { changeNote?: string };
  } = req.body ?? {};

  if (!moduleId || !subtopicId || !provisionId || !updates) {
    return res.status(400).json({ success: false, message: 'Missing provision identifier or update fields.' });
  }

  try {
    await queuePolicyWrite(async () => {
      const nextPolicies = activePolicies.map(hydrateCategoryStructure);
      const modIdx = nextPolicies.findIndex(m => m.id === moduleId);
      if (modIdx < 0) throw new Error('Parent policy module not found.');

      const mod = nextPolicies[modIdx];
      const subtopics = (mod.subtopics || []).map(s => ({ ...s, provisions: [...s.provisions] }));
      const subIdx = subtopics.findIndex(s => s.id === subtopicId);
      if (subIdx < 0) throw new Error('Subtopic not found.');

      const provIdx = subtopics[subIdx].provisions.findIndex(p => p.id === provisionId);
      if (provIdx < 0) throw new Error('Policy provision not found.');

      const existing = subtopics[subIdx].provisions[provIdx];
      const snapshot = createProvisionVersionSnapshot(existing, updates.changeNote || 'Edited in Admin Dashboard');
      const nextTitle = typeof updates.title === 'string' && updates.title.trim() ? updates.title.trim() : existing.title;
      const nextContent = typeof updates.content === 'string' && updates.content.trim() ? updates.content.trim() : existing.content;
      const nextPage = typeof updates.sourcePageNumber === 'number' && updates.sourcePageNumber > 0
        ? Math.floor(updates.sourcePageNumber)
        : existing.sourcePageNumber;

      subtopics[subIdx].provisions[provIdx] = {
        ...existing,
        title: nextTitle,
        content: nextContent,
        conditions: Array.isArray(updates.conditions) ? updates.conditions : existing.conditions,
        eligibilityRequirements: Array.isArray(updates.eligibilityRequirements)
          ? updates.eligibilityRequirements
          : existing.eligibilityRequirements,
        exceptions: Array.isArray(updates.exceptions) ? updates.exceptions : existing.exceptions,
        keywords: Array.isArray(updates.keywords) ? updates.keywords : existing.keywords,
        sourcePageNumber: nextPage,
        pageNumbers: [nextPage],
        sourceReference: `${existing.documentName} — Page ${nextPage}`,
        lastUpdated: new Date().toISOString().slice(0, 10),
        version: (existing.version || 1) + 1,
        contentHash: computeFingerprint(nextContent),
        normalizedHash: computeFingerprint(normalizePolicyText(`${nextTitle} ${nextContent}`)),
        versionHistory: [...(existing.versionHistory || []), snapshot]
      };

      nextPolicies[modIdx] = rebuildCategoryDerivedFields({
        ...mod,
        subtopics,
        version: (mod.version || 1) + 1
      });

      const normalized = normalizePolicies(nextPolicies);
      await persistPolicies(normalized);
      activePolicies = normalized;
    });

    return res.json({ success: true, policies: activePolicies });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not update provision.';
    return res.status(message.includes('not found') ? 404 : 500).json({ success: false, message });
  }
});

// ─── Delete a single provision safely to Recycle Bin ───────────────────────
app.post('/api/admin/provisions/delete', async (req, res) => {
  if (!requireAdminSession(req, res)) return;

  const { moduleId, subtopicId, provisionId } = req.body ?? {};
  if (!moduleId || !subtopicId || !provisionId) {
    return res.status(400).json({ success: false, message: 'Missing provision identifier.' });
  }

  try {
    await queuePolicyWrite(async () => {
      const nextPolicies = activePolicies.map(hydrateCategoryStructure);
      const modIdx = nextPolicies.findIndex(m => m.id === moduleId);
      if (modIdx < 0) throw new Error('Parent policy module not found.');

      const mod = nextPolicies[modIdx];
      const allModuleProvs = flattenProvisions([mod]);
      const subIdx = (mod.subtopics || []).findIndex(s => s.id === subtopicId);
      if (subIdx < 0) throw new Error('Subtopic not found.');
      const targetSub = mod.subtopics![subIdx];
      const provIdx = targetSub.provisions.findIndex(p => p.id === provisionId);
      if (provIdx < 0) throw new Error('Policy provision not found.');

      const targetProv = targetSub.provisions[provIdx];
      const bookIndex = nextPolicies
        .filter(p => p.policyType === mod.policyType)
        .sort((a, b) => a.pageNumber - b.pageNumber)
        .findIndex(p => p.id === mod.id);

      // If this is the only provision in the module, move the entire module to Recycle Bin
      if (allModuleProvs.length <= 1) {
        const nextDeleted: DeletedPolicy[] = [
          ...deletedPolicies,
          {
            id: mod.id,
            policy: mod,
            originalPolicyType: mod.policyType,
            originalPageNumber: mod.sourcePageNumber ?? mod.pageNumber,
            originalIndex: Math.max(0, bookIndex),
            deletedAt: new Date().toISOString()
          }
        ];
        const remaining = normalizePolicies(nextPolicies.filter(m => m.id !== mod.id));
        await Promise.all([persistPolicies(remaining), persistDeletedPolicies(nextDeleted)]);
        activePolicies = remaining;
        deletedPolicies = nextDeleted;
        return;
      }

      // Otherwise remove just the provision and record it in Recycle Bin
      const nextSubtopics = (mod.subtopics || [])
        .map(s => (s.id === subtopicId ? { ...s, provisions: s.provisions.filter(p => p.id !== provisionId) } : s))
        .filter(s => s.provisions.length > 0);

      nextPolicies[modIdx] = rebuildCategoryDerivedFields({ ...mod, subtopics: nextSubtopics });
      const normalized = normalizePolicies(nextPolicies);

      const singleWrapper: PolicyCategory = {
        ...mod,
        id: mod.id,
        title: `${mod.title} — ${targetProv.title}`,
        summary: targetProv.content.slice(0, 140),
        content: targetProv.content,
        sourcePageNumber: targetProv.sourcePageNumber,
        keywords: targetProv.keywords,
        subtopics: [{
          ...targetSub,
          provisions: [targetProv]
        }]
      };

      const nextDeleted: DeletedPolicy[] = [
        ...deletedPolicies,
        {
          id: targetProv.id,
          policy: singleWrapper,
          originalPolicyType: mod.policyType,
          originalPageNumber: targetProv.sourcePageNumber,
          originalIndex: Math.max(0, bookIndex),
          deletedAt: new Date().toISOString(),
          deletedProvision: targetProv,
          parentModuleTitle: mod.title
        }
      ];

      await Promise.all([persistPolicies(normalized), persistDeletedPolicies(nextDeleted)]);
      activePolicies = normalized;
      deletedPolicies = nextDeleted;
    });

    return res.json({ success: true, policies: activePolicies, deletedPolicies });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not delete provision.';
    return res.status(message.includes('not found') ? 404 : 500).json({ success: false, message });
  }
});

// Primary policy query endpoint
app.post('/api/chat/ask', async (req, res) => {
  try {
    const {
      query,
      role = 'consultant',
      employeeId = ''
    }: {
      query: string;
      role: PolicyRole | 'admin';
      employeeId?: string;
    } = req.body;

    if (!query || typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({ error: 'Query is required.' });
    }

    const currentPolicies = activePolicies;

    const trimmedQuery = query.trim();

    // 1. Guardrail: Check Out-Of-Domain
    if (checkIsOutOfDomain(trimmedQuery, currentPolicies)) {
      return res.json({
        answer: "⚠️ **Not Related to Company or Policy:** This question is outside the scope of Insighte's company policies, shadow teaching operations, and institutional guidelines. Please ask questions related to Insighte shadow teacher protocols, IEP execution, leave policy, POSH guidelines, or compensation.",
        isOutOfDomain: true,
        citations: []
      });
    }

    // 2. Guardrail: Consultant inquiring about Employee-only policies
    if (role === 'consultant' && checkConsultantQueryingEmployeePolicy(trimmedQuery, role)) {
      return res.json({
        answer: "🔒 **Access Restricted:** You are currently in **Consultant** mode. Internal full-time employee policies (such as permanent staff paid leave quotas, Provident Fund, health insurance, and annual appraisal cycles) are strictly confidential and restricted to verified Insighte employees. Please switch to **Employee** mode and provide your Employee ID to access these policies.",
        requiresEmployeeId: true,
        citations: [],
        suggestedActions: [
          { label: 'Switch to Employee & Verify ID', action: 'switch_role', payload: { role: 'employee' } }
        ]
      });
    }

    // 3. If in Employee role, verify Employee ID validity
    let isVerifiedEmployee = false;
    if (role === 'employee') {
      isVerifiedEmployee = validateEmployeeId(employeeId);
      if (!isVerifiedEmployee) {
        return res.json({
          answer: "⚠️ **Employee ID Required:** To access internal Insighte Employee Policies, please enter a valid Employee ID (e.g., `INS-EMP-1042` or `INS-EMP-2024`).",
          requiresEmployeeId: true,
          citations: []
        });
      }
    }

    // 4. Retrieve Provision-Level Context
    const retrievalRole = role === 'admin' ? 'employee' : role;
    const { matchedProvisions, citations } = retrievePolicyContext(trimmedQuery, currentPolicies, retrievalRole);

    if (matchedProvisions.length === 0) {
      return res.json({
        answer: `The uploaded ${retrievalRole.toUpperCase()} policy knowledge base does not contain sufficient information to answer this question. Please contact your Insighte Case Coordinator or HR at ${INSIGHTE_COMPANY_PROFILE.supportEmail}.`,
        citations: [],
        isOutOfDomain: false,
        requiresEmployeeId: false
      });
    }

    const contextText = matchedProvisions.map((prov, idx) => {
      const extras = [
        prov.eligibilityRequirements.length ? `ELIGIBILITY: ${prov.eligibilityRequirements.join('; ')}` : '',
        prov.conditions.length ? `CONDITIONS: ${prov.conditions.join('; ')}` : '',
        prov.exceptions.length ? `EXCEPTIONS: ${prov.exceptions.join('; ')}` : ''
      ].filter(Boolean).join('\n');

      return [
        `=== [PROVISION ${idx + 1}] DOCUMENT: ${prov.documentName} | POLICY BOOK: ${prov.policyType.toUpperCase()} | MODULE: ${prov.parentModuleTitle} | SUBTOPIC: ${prov.subtopicTitle} | ORIGINAL PAGE: ${prov.sourcePageNumber} ===`,
        `PROVISION TITLE: ${prov.title}`,
        `DETAILS:\n${prov.content}`,
        extras,
        `SOURCE REFERENCE: ${prov.sourceReference}`
      ].filter(Boolean).join('\n');
    }).join('\n\n');

    // 5. Generate Answer via Gemini API with fast timeout & instant local fallback
    let responseText = '';

    if (ai) {
      try {
        const systemInstruction = `You are the official AI Policy Assistant for "Insighte" (Child Development & Inclusive Education Services).
Insighte provides shadow teachers, special education consultants, and clinical therapists for children with Autism Spectrum Disorder (ASD), ADHD, and developmental delays.

USER ROLE: ${role.toUpperCase()}
${role === 'employee' ? `VERIFIED EMPLOYEE ID: ${employeeId}` : role === 'admin' ? 'ADMINISTRATOR with full access to consultant and employee policy handbooks' : 'CONSULTANT (CONTRACTUAL / SHADOW TEACHER)'}

INSTRUCTIONS:
1. Answer the user's question accurately, concisely, and warmly based ONLY on the retrieved Policy Provisions below.
2. List the relevant policy provisions and their exact conditions, eligibility requirements, and exceptions whenever present.
3. ALWAYS cite the exact Source Document, Section/Subtopic, and Original Page Number from the context (e.g. "[${matchedProvisions[0]?.policyType === 'consultant' ? 'Consultant Policy Book' : 'Employee Policy Book'} — Section, Page N]").
4. Never fabricate page numbers, policy provisions, or legal commitments not present in the retrieved provisions.
5. If the retrieved provisions do not contain enough information to answer a specific part of the question, explicitly state that the uploaded policy knowledge base does not contain sufficient information for that detail and advise contacting ${INSIGHTE_COMPANY_PROFILE.supportEmail}.
6. Format your answer cleanly with Markdown bolding and bullet points.`;

        const prompt = `COMPANY CONTEXT:
${INSIGHTE_COMPANY_PROFILE.name} - ${INSIGHTE_COMPANY_PROFILE.tagline}
Core focus: ${INSIGHTE_COMPANY_PROFILE.description}

RETRIEVED POLICY CONTEXT:
${contextText}

USER QUESTION:
"${trimmedQuery}"

Provide a grounded, professional response with explicit page citations:`;

        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('AI generation timeout')), 15000)
        );

        const geminiPromise = ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: prompt,
          config: {
            systemInstruction,
            temperature: 0.2,
          },
        }).catch((err) => {
          console.warn('[Policy AI Chat] gemini-3.5-flash-lite failed, falling back to gemini-3.8-flash (low thinking):', err?.message || err);
          return ai.models.generateContent({
            model: 'gemini-3.8-flash',
            contents: prompt,
            config: {
              systemInstruction,
              temperature: 0.2,
              thinkingConfig: {
                thinkingLevel: 'low' as any
              }
            },
          });
        });

        const geminiResponse = await Promise.race([geminiPromise, timeoutPromise]);
        responseText = geminiResponse.text || '';
      } catch (err: any) {
        console.warn('Gemini API call skipped or timed out, using instant policy fallback:', err?.message || err);
      }
    }

    // High quality instant fallback ensuring 0% error rate with instant response
    if (!responseText) {
      const local = generateLocalPolicyResponse(trimmedQuery, currentPolicies, retrievalRole as any);
      responseText = local.text;
    }

    return res.json({
      answer: responseText,
      citations,
      isOutOfDomain: false,
      requiresEmployeeId: false
    });
  } catch (error: any) {
    console.error('Error in /api/chat/ask:', error);
    // Even in catch block, provide fallback answer from active policies instead of 500 error
    const fallbackRole = req.body?.role === 'admin' ? 'employee' : 'consultant';
    const local = generateLocalPolicyResponse(req.body?.query || '', activePolicies, fallbackRole);
    return res.json({
      answer: local.text,
      citations: local.citations,
      isOutOfDomain: false,
      requiresEmployeeId: false
    });
  }
});

// Setup Vite in Dev or Static files in Production
async function startServer() {
  // Ensure temp upload directory exists
  await mkdir(uploadsTmpDir, { recursive: true });

  // Load persisted policies from disk (overrides defaults if present)
  await loadPersistedPoliciesIntoMemory();

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, () => {
    console.log(`Insighte Policy AI Server listening on port ${PORT}`);
  });
}

startServer();
