import {
  DocumentPage,
  PolicyCategory,
  PolicyDocumentRecord,
  PolicyProvision,
  PolicyRole,
  PolicySubtopic,
  ProvisionVersion
} from '../types';

/**
 * Deterministic 64-bit hex fingerprint (dual FNV-1a) usable in both Node and browser environments.
 */
export function computeFingerprint(input: string): string {
  const str = input || '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${part1}${part2}`;
}

export function normalizePolicyText(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeHeadingText(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/^\d+(?:\.\d+)*\s*[-.:)]*\s*/, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\b(policy|handbook|guidelines|guideline|protocol|protocols|section|rules|rule|module)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeTextJaccardSimilarity(a: string, b: string): number {
  const wordsA = new Set(normalizePolicyText(a).split(/\s+/).filter(w => w.length > 2));
  const wordsB = new Set(normalizePolicyText(b).split(/\s+/).filter(w => w.length > 2));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let intersection = 0;
  for (const word of wordsA) {
    if (wordsB.has(word)) intersection++;
  }
  const union = wordsA.size + wordsB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function getDefaultDocumentMeta(policyType: PolicyRole): { documentId: string; documentName: string } {
  return policyType === 'consultant'
    ? { documentId: 'builtin-consultant-handbook', documentName: 'Insighte Consultant Policy Handbook' }
    : { documentId: 'builtin-employee-manual', documentName: 'Insighte Employee Service Manual' };
}

function extractBulletsMatching(lines: string[], pattern: RegExp): string[] {
  return lines
    .map(line => line.replace(/^[-•*]\s*/, '').trim())
    .filter(line => line.length > 3 && pattern.test(line));
}

function parseContentIntoSubtopics(category: PolicyCategory, documentId: string, documentName: string): PolicySubtopic[] {
  const rawContent = (category.content || '').trim();
  const basePage = category.sourcePageNumber ?? category.pageNumber ?? 1;
  const subtopics: PolicySubtopic[] = [];

  if (!rawContent) return subtopics;

  // Match headings like "1.1 Title", "2.3 Something", "10.2 Title" at start of a line
  const lines = rawContent.split(/\r?\n/);
  const sectionHeaderRegex = /^(\d+\.\d+)\s+(.+)$/;

  interface SectionBlock {
    code: string;
    title: string;
    bodyLines: string[];
  }

  const blocks: SectionBlock[] = [];
  let current: SectionBlock | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    const match = trimmed.match(sectionHeaderRegex);
    if (match) {
      if (current) blocks.push(current);
      current = { code: match[1], title: match[2].trim(), bodyLines: [] };
    } else if (current) {
      current.bodyLines.push(line);
    }
  }
  if (current) blocks.push(current);

  if (blocks.length === 0) {
    const subtopicId = `${category.id}__sub_1`;
    const provisionId = `${category.id}__prov_1`;
    const normalized = normalizePolicyText(rawContent);
    const bodyLines = rawContent.split(/\r?\n/).filter(Boolean);
    const provision: PolicyProvision = {
      id: provisionId,
      documentId,
      policyType: category.policyType,
      categoryName: category.categoryName || category.title,
      parentModuleId: category.id,
      parentModuleTitle: category.title,
      subtopicId,
      subtopicTitle: category.title,
      title: category.title,
      content: rawContent,
      conditions: extractBulletsMatching(bodyLines, /\b(must|shall|required|mandatory|prior|advance|unless|only if|subject to|within)\b/i),
      eligibilityRequirements: extractBulletsMatching(bodyLines, /\b(eligib|permanent|full-time|contractual|consultant|employees with|at least|minimum service)\b/i),
      exceptions: extractBulletsMatching(bodyLines, /\b(except|exception|unless|emergency|exempt|waived|prohibit)\b/i),
      keywords: Array.isArray(category.keywords) ? [...category.keywords] : [],
      documentName,
      sourcePageNumber: basePage,
      pageNumbers: [basePage],
      sourceReference: `${documentName} — Page ${basePage}`,
      lastUpdated: category.lastUpdated,
      version: category.version || 1,
      contentHash: computeFingerprint(rawContent),
      normalizedHash: computeFingerprint(normalized),
      versionHistory: []
    };
    subtopics.push({
      id: subtopicId,
      moduleId: category.id,
      code: `${category.pageNumber}.1`,
      title: category.title,
      summary: category.summary,
      sourcePageNumber: basePage,
      provisions: [provision]
    });
    return subtopics;
  }

  blocks.forEach((block, index) => {
    const bodyText = block.bodyLines.join('\n').trim() || block.title;
    const subtopicId = `${category.id}__sub_${index + 1}`;
    const provisionId = `${category.id}__prov_${index + 1}`;
    const normalized = normalizePolicyText(`${block.title} ${bodyText}`);
    const blockLines = bodyText.split(/\r?\n/).filter(Boolean);

    const provision: PolicyProvision = {
      id: provisionId,
      documentId,
      policyType: category.policyType,
      categoryName: category.categoryName || category.title,
      parentModuleId: category.id,
      parentModuleTitle: category.title,
      subtopicId,
      subtopicTitle: block.title,
      title: block.title,
      content: bodyText,
      conditions: extractBulletsMatching(blockLines, /\b(must|shall|required|mandatory|prior|advance|only if|subject to|within|notice)\b/i),
      eligibilityRequirements: extractBulletsMatching(blockLines, /\b(eligib|permanent|full-time|contractual|consultant|employees with|at least|service)\b/i),
      exceptions: extractBulletsMatching(blockLines, /\b(except|exception|unless|emergency|exempt|waived|unavoidable)\b/i),
      keywords: Array.isArray(category.keywords) ? [...category.keywords] : [],
      documentName,
      sourcePageNumber: basePage,
      pageNumbers: [basePage],
      sourceReference: `${documentName} — Section ${block.code}, Page ${basePage}`,
      lastUpdated: category.lastUpdated,
      version: category.version || 1,
      contentHash: computeFingerprint(bodyText),
      normalizedHash: computeFingerprint(normalized),
      versionHistory: []
    };

    subtopics.push({
      id: subtopicId,
      moduleId: category.id,
      code: block.code,
      title: block.title,
      sourcePageNumber: basePage,
      provisions: [provision]
    });
  });

  return subtopics;
}

/**
 * Safely hydrates a PolicyCategory (including legacy or built-in policies) so it always
 * carries parent module, subtopic, and provision metadata without dropping original text.
 */
export function hydrateCategoryStructure(category: PolicyCategory): PolicyCategory {
  const defaults = getDefaultDocumentMeta(category.policyType);
  const documentId = category.documentId || defaults.documentId;
  const documentName = category.documentName || defaults.documentName;
  const sourcePageNumber = Number.isFinite(category.sourcePageNumber)
    ? Number(category.sourcePageNumber)
    : category.pageNumber;

  let subtopics: PolicySubtopic[];
  if (Array.isArray(category.subtopics) && category.subtopics.length > 0) {
    subtopics = category.subtopics.map((sub, subIdx) => {
      const subId = sub.id || `${category.id}__sub_${subIdx + 1}`;
      const provisions: PolicyProvision[] = Array.isArray(sub.provisions)
        ? sub.provisions.map((prov, provIdx) => {
            const provPage = Number.isFinite(prov.sourcePageNumber)
              ? Number(prov.sourcePageNumber)
              : sub.sourcePageNumber ?? sourcePageNumber;
            const provDocName = prov.documentName || documentName;
            const provContent = prov.content || '';
            return {
              ...prov,
              id: prov.id || `${subId}__prov_${provIdx + 1}`,
              documentId: prov.documentId || documentId,
              policyType: prov.policyType || category.policyType,
              categoryName: prov.categoryName || category.categoryName || category.title,
              parentModuleId: category.id,
              parentModuleTitle: category.title,
              subtopicId: subId,
              subtopicTitle: sub.title,
              title: prov.title || sub.title,
              content: provContent,
              conditions: Array.isArray(prov.conditions) ? prov.conditions : [],
              eligibilityRequirements: Array.isArray(prov.eligibilityRequirements) ? prov.eligibilityRequirements : [],
              exceptions: Array.isArray(prov.exceptions) ? prov.exceptions : [],
              keywords: Array.isArray(prov.keywords) ? prov.keywords : [],
              documentName: provDocName,
              sourcePageNumber: provPage,
              pageNumbers: Array.isArray(prov.pageNumbers) && prov.pageNumbers.length > 0 ? prov.pageNumbers : [provPage],
              sourceReference: prov.sourceReference || `${provDocName} — ${sub.code ? `Section ${sub.code}, ` : ''}Page ${provPage}`,
              lastUpdated: prov.lastUpdated || category.lastUpdated,
              version: prov.version || 1,
              contentHash: prov.contentHash || computeFingerprint(provContent),
              normalizedHash: prov.normalizedHash || computeFingerprint(normalizePolicyText(`${prov.title} ${provContent}`)),
              versionHistory: Array.isArray(prov.versionHistory) ? prov.versionHistory : []
            };
          })
        : [];

      return {
        ...sub,
        id: subId,
        moduleId: category.id,
        sourcePageNumber: sub.sourcePageNumber ?? sourcePageNumber,
        provisions
      };
    });
  } else {
    subtopics = parseContentIntoSubtopics(
      { ...category, sourcePageNumber },
      documentId,
      documentName
    );
  }

  return {
    ...category,
    categoryName: category.categoryName || category.title,
    sourcePageNumber,
    documentId,
    documentName,
    sourceReference: category.sourceReference || `${documentName} — Page ${sourcePageNumber}`,
    version: category.version || 1,
    contentHash: category.contentHash || computeFingerprint(category.content || ''),
    subtopics
  };
}

export function hydratePolicies(policies: PolicyCategory[]): PolicyCategory[] {
  return policies.map(hydrateCategoryStructure);
}

/**
 * Rebuilds flat display fields (content, keywords, sourcePageNumber, contentHash) from subtopics/provisions
 * after a provision edit/merge/deletion inside a module.
 */
export function rebuildCategoryDerivedFields(category: PolicyCategory): PolicyCategory {
  const hydrated = hydrateCategoryStructure(category);
  const subtopics = hydrated.subtopics || [];
  if (subtopics.length === 0) {
    return hydrated;
  }

  const lines: string[] = [];
  const keywordSet = new Set<string>(hydrated.keywords || []);
  let minPage = hydrated.sourcePageNumber ?? hydrated.pageNumber ?? 1;
  const pageCandidates: number[] = [];

  subtopics.forEach((sub, idx) => {
    const code = sub.code || `${hydrated.pageNumber}.${idx + 1}`;
    lines.push(`${code} ${sub.title}`);
    for (const prov of sub.provisions) {
      if (Number.isFinite(prov.sourcePageNumber) && prov.sourcePageNumber > 0) {
        pageCandidates.push(prov.sourcePageNumber);
      }
      if (prov.title && normalizeHeadingText(prov.title) !== normalizeHeadingText(sub.title)) {
        lines.push(`• ${prov.title} (Page ${prov.sourcePageNumber})`);
      }
      lines.push(prov.content);
      if (prov.eligibilityRequirements.length > 0) {
        lines.push(`Eligibility: ${prov.eligibilityRequirements.join('; ')}`);
      }
      if (prov.conditions.length > 0) {
        lines.push(`Conditions: ${prov.conditions.join('; ')}`);
      }
      if (prov.exceptions.length > 0) {
        lines.push(`Exceptions: ${prov.exceptions.join('; ')}`);
      }
      prov.keywords.forEach(k => keywordSet.add(k.toLowerCase().trim()));
    }
    lines.push('');
  });

  if (pageCandidates.length > 0) {
    minPage = Math.min(...pageCandidates);
  }

  const rebuiltContent = lines.join('\n').trim();
  return {
    ...hydrated,
    sourcePageNumber: hydrated.sourcePageNumber ?? minPage,
    content: rebuiltContent || hydrated.content,
    keywords: Array.from(keywordSet).filter(Boolean),
    contentHash: computeFingerprint(rebuiltContent || hydrated.content),
    lastUpdated: new Date().toISOString().slice(0, 10)
  };
}

export function flattenProvisions(categories: PolicyCategory[]): PolicyProvision[] {
  const all: PolicyProvision[] = [];
  for (const cat of categories) {
    const hydrated = hydrateCategoryStructure(cat);
    for (const sub of hydrated.subtopics || []) {
      for (const prov of sub.provisions || []) {
        all.push({
          ...prov,
          parentModuleId: hydrated.id,
          parentModuleTitle: hydrated.title,
          policyType: hydrated.policyType,
          subtopicId: sub.id,
          subtopicTitle: sub.title
        });
      }
    }
  }
  return all;
}

export function createProvisionVersionSnapshot(provision: PolicyProvision, changeNote?: string): ProvisionVersion {
  return {
    version: provision.version || 1,
    updatedAt: provision.lastUpdated || new Date().toISOString().slice(0, 10),
    title: provision.title,
    content: provision.content,
    conditions: [...(provision.conditions || [])],
    eligibilityRequirements: [...(provision.eligibilityRequirements || [])],
    exceptions: [...(provision.exceptions || [])],
    keywords: [...(provision.keywords || [])],
    sourcePageNumber: provision.sourcePageNumber,
    documentName: provision.documentName,
    changeNote
  };
}

/**
 * Generates virtual DocumentPage records from built-in / legacy categories when no uploaded PDF document exists.
 */
export function buildBuiltinDocuments(categories: PolicyCategory[]): PolicyDocumentRecord[] {
  const byDoc = new Map<string, { fileName: string; policyType: PolicyRole; pages: Map<number, string[]>; moduleIds: string[] }>();

  for (const cat of categories) {
    const hydrated = hydrateCategoryStructure(cat);
    const docId = hydrated.documentId || getDefaultDocumentMeta(hydrated.policyType).documentId;
    if (!docId.startsWith('builtin-')) continue;
    const docName = hydrated.documentName || getDefaultDocumentMeta(hydrated.policyType).documentName;
    if (!byDoc.has(docId)) {
      byDoc.set(docId, { fileName: docName, policyType: hydrated.policyType, pages: new Map(), moduleIds: [] });
    }
    const entry = byDoc.get(docId)!;
    entry.moduleIds.push(hydrated.id);
    const pNum = hydrated.sourcePageNumber ?? hydrated.pageNumber ?? 1;
    const existingLines = entry.pages.get(pNum) || [];
    existingLines.push(`=== ${hydrated.title} ===\n${hydrated.content}`);
    entry.pages.set(pNum, existingLines);
  }

  const records: PolicyDocumentRecord[] = [];
  for (const [id, entry] of byDoc.entries()) {
    const pages: DocumentPage[] = Array.from(entry.pages.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([pageNumber, parts]) => ({ pageNumber, text: parts.join('\n\n') }));
    const combinedText = pages.map(p => p.text).join('\n\n');
    records.push({
      id,
      fileName: entry.fileName,
      policyType: entry.policyType,
      contentHash: computeFingerprint(combinedText),
      normalizedHash: computeFingerprint(normalizePolicyText(combinedText)),
      wordCount: combinedText.split(/\s+/).filter(Boolean).length,
      charCount: combinedText.length,
      pageCount: pages.length,
      pages,
      uploadedAt: '2025-01-15T00:00:00.000Z',
      lastAnalyzedAt: '2025-01-15T00:00:00.000Z',
      moduleIds: entry.moduleIds
    });
  }
  return records;
}

