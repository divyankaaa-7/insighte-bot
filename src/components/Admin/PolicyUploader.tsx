import React, { useState, useRef, useCallback, useMemo } from 'react';
import {
  Upload,
  FileText,
  Sparkles,
  CheckCircle2,
  XCircle,
  Edit3,
  Save,
  X,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  RotateCcw,
  Check,
  Briefcase,
  BookOpen,
  Loader2,
  Info,
  Layers,
  GitCompare,
  CopyCheck,
  FileSearch
} from 'lucide-react';
import {
  DocumentDuplicateInfo,
  DocumentPage,
  DraftPolicyModule,
  DraftProvisionItem,
  DuplicateMatchStatus,
  PolicyCategory,
  PolicyRole
} from '../../types';

interface PolicyUploaderProps {
  existingPolicies: PolicyCategory[];
  onUpdatePolicies: (updated: PolicyCategory[]) => void;
}

type UploadStep = 'select-type' | 'drop-file' | 'preview-text' | 'analyzing' | 'review' | 'done';
type ReviewFilter = 'all' | 'new' | 'modified' | 'conflict' | 'exact_duplicate';

const MAX_FILE_MB = 20;
const ALLOWED_EXTS = ['.pdf', '.docx', '.txt'];

function ConfidenceBadge({ score }: { score?: number }) {
  if (score === undefined) return null;
  const pct = Math.round(score * 100);
  const color =
    pct >= 80 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' :
    pct >= 50 ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' :
                'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300';
  return (
    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${color}`}>
      AI {pct}%
    </span>
  );
}

function MatchStatusBadge({ status }: { status: DuplicateMatchStatus }) {
  switch (status) {
    case 'new':
      return (
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
          New Provision
        </span>
      );
    case 'exact_duplicate':
      return (
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
          Existing Duplicate
        </span>
      );
    case 'modified':
      return (
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
          Modified Existing
        </span>
      );
    case 'conflict':
      return (
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
          Potential Conflict
        </span>
      );
  }
}

function StepIndicator({ current, step, label }: { current: UploadStep; step: UploadStep; label: string }) {
  const steps: UploadStep[] = ['select-type', 'drop-file', 'preview-text', 'analyzing', 'review', 'done'];
  const ci = steps.indexOf(current);
  const si = steps.indexOf(step);
  const done = ci > si;
  const active = ci === si;
  return (
    <div className={`flex items-center gap-1.5 text-xs font-medium transition-colors ${
      active ? 'text-pink-500' : done ? 'text-emerald-500' : 'text-slate-400 dark:text-slate-600'
    }`}>
      <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
        active ? 'bg-pink-500 text-white' :
        done ? 'bg-emerald-500 text-white' :
        'bg-slate-200 dark:bg-slate-700'
      }`}>
        {done ? '✓' : si + 1}
      </span>
      {label}
    </div>
  );
}

export const PolicyUploader: React.FC<PolicyUploaderProps> = ({
  onUpdatePolicies
}) => {
  const [step, setStep] = useState<UploadStep>('select-type');
  const [policyType, setPolicyType] = useState<PolicyRole>('consultant');
  const [dragging, setDragging] = useState(false);

  const [uploadError, setUploadError] = useState('');
  const [uploadLoading, setUploadLoading] = useState(false);
  const [fileName, setFileName] = useState('');
  const [wordCount, setWordCount] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [pages, setPages] = useState<DocumentPage[]>([]);
  const [extractedText, setExtractedText] = useState('');
  const [showFullText, setShowFullText] = useState(false);

  const [analysisError, setAnalysisError] = useState('');
  const [isQuotaExceeded, setIsQuotaExceeded] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [wasTruncated, setWasTruncated] = useState(false);
  const [warningMessage, setWarningMessage] = useState('');

  const [documentId, setDocumentId] = useState('');
  const [documentDuplicate, setDocumentDuplicate] = useState<DocumentDuplicateInfo | null>(null);
  const [draftModules, setDraftModules] = useState<DraftPolicyModule[]>([]);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');

  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>({});
  const [expandedSubtopics, setExpandedSubtopics] = useState<Record<string, boolean>>({});
  const [editingProvId, setEditingProvId] = useState<string | null>(null);
  const [editBuf, setEditBuf] = useState<{
    title: string;
    content: string;
    conditions: string;
    eligibilityRequirements: string;
    exceptions: string;
    keywords: string;
    sourcePageNumber: number;
  }>({
    title: '',
    content: '',
    conditions: '',
    eligibilityRequirements: '',
    exceptions: '',
    keywords: '',
    sourcePageNumber: 1
  });

  const [sourcePreviewPage, setSourcePreviewPage] = useState<number | null>(null);
  const [isCommitting, setIsCommitting] = useState(false);
  const [commitStats, setCommitStats] = useState<{ addedCount: number; updatedCount: number }>({
    addedCount: 0,
    updatedCount: 0
  });

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleReset = () => {
    setStep('select-type');
    setUploadError('');
    setUploadLoading(false);
    setFileName('');
    setWordCount(0);
    setPageCount(0);
    setPages([]);
    setExtractedText('');
    setShowFullText(false);
    setAnalysisError('');
    setIsQuotaExceeded(false);
    setIsAnalyzing(false);
    setWasTruncated(false);
    setWarningMessage('');
    setDocumentId('');
    setDocumentDuplicate(null);
    setDraftModules([]);
    setReviewFilter('all');
    setExpandedModules({});
    setExpandedSubtopics({});
    setEditingProvId(null);
    setSourcePreviewPage(null);
    setCommitStats({ addedCount: 0, updatedCount: 0 });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFile = useCallback(async (file: File) => {
    setUploadError('');
    const ext = '.' + (file.name.split('.').pop() ?? '').toLowerCase();
    if (!ALLOWED_EXTS.includes(ext)) {
      setUploadError(`Unsupported file type "${ext}". Please upload a PDF, DOCX, or TXT file.`);
      return;
    }
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      setUploadError(`File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Maximum allowed: ${MAX_FILE_MB} MB.`);
      return;
    }

    setUploadLoading(true);
    setStep('drop-file');

    const formData = new FormData();
    formData.append('file', file);

    try {
      const res = await fetch('/api/admin/upload-policy', { method: 'POST', body: formData });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Upload failed.');
      setFileName(data.fileName);
      setWordCount(data.wordCount);
      setPageCount(data.pageCount || (Array.isArray(data.pages) ? data.pages.length : 1));
      setPages(Array.isArray(data.pages) ? data.pages : []);
      setExtractedText(data.text);
      setStep('preview-text');
    } catch (err: any) {
      setUploadError(err.message || 'Upload failed. Please try again.');
      setStep('drop-file');
    } finally {
      setUploadLoading(false);
    }
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }, [handleFile]);

  const onFileInput = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
  }, [handleFile]);

  const handleAnalyze = async () => {
    if (isAnalyzing) return;
    setIsAnalyzing(true);
    setAnalysisError('');
    setIsQuotaExceeded(false);
    setStep('analyzing');
    try {
      const res = await fetch('/api/admin/analyze-policy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: extractedText,
          pages,
          fileName,
          policyType
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        if (res.status === 429 || data.isQuotaExceeded) {
          setIsQuotaExceeded(true);
        }
        throw new Error(data.message || 'AI analysis failed.');
      }

      const modules: DraftPolicyModule[] = Array.isArray(data.draftModules) ? data.draftModules : [];
      setDocumentId(data.documentId || '');
      setDocumentDuplicate(data.documentDuplicate || null);
      setDraftModules(modules);
      if (Array.isArray(data.pages) && data.pages.length > 0) {
        setPages(data.pages);
      }

      const modExp: Record<string, boolean> = {};
      const subExp: Record<string, boolean> = {};
      modules.forEach(m => {
        modExp[m.id] = true;
        m.subtopics.forEach(s => {
          subExp[s.id] = true;
        });
      });
      setExpandedModules(modExp);
      setExpandedSubtopics(subExp);
      setReviewFilter('all');

      setWasTruncated(Boolean(data.wasTruncated));
      setWarningMessage(data.warning || '');
      setStep('review');
    } catch (err: any) {
      const errorMsg = err.message || 'Analysis failed. Please try again.';
      if (errorMsg.includes('429') || errorMsg.includes('quota') || errorMsg.includes('RESOURCE_EXHAUSTED')) {
        setIsQuotaExceeded(true);
      }
      setAnalysisError(errorMsg);
      setStep('preview-text');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const reviewStats = useMemo(() => {
    let totalProvisions = 0;
    let totalSubtopics = 0;
    let newCount = 0;
    let duplicateCount = 0;
    let modifiedCount = 0;
    let conflictCount = 0;
    let approvedCount = 0;

    for (const mod of draftModules) {
      totalSubtopics += mod.subtopics.length;
      for (const sub of mod.subtopics) {
        for (const prov of sub.provisions) {
          totalProvisions++;
          if (prov.matchStatus === 'new') newCount++;
          else if (prov.matchStatus === 'exact_duplicate') duplicateCount++;
          else if (prov.matchStatus === 'modified') modifiedCount++;
          else if (prov.matchStatus === 'conflict') conflictCount++;
          if (prov.approved) approvedCount++;
        }
      }
    }

    return {
      totalModules: draftModules.length,
      totalSubtopics,
      totalProvisions,
      newCount,
      duplicateCount,
      modifiedCount,
      conflictCount,
      approvedCount
    };
  }, [draftModules]);

  const toggleProvisionApprove = (modId: string, subId: string, provId: string) => {
    setDraftModules(prev => prev.map(mod => {
      if (mod.id !== modId) return mod;
      return {
        ...mod,
        subtopics: mod.subtopics.map(sub => {
          if (sub.id !== subId) return sub;
          return {
            ...sub,
            provisions: sub.provisions.map(p => p.id === provId ? { ...p, approved: !p.approved } : p)
          };
        })
      };
    }));
  };

  const approveAllNew = () => {
    setDraftModules(prev => prev.map(mod => ({
      ...mod,
      subtopics: mod.subtopics.map(sub => ({
        ...sub,
        provisions: sub.provisions.map(p =>
          p.matchStatus === 'new' ? { ...p, approved: true } : p
        )
      }))
    })));
  };

  const approveAllActionable = () => {
    setDraftModules(prev => prev.map(mod => ({
      ...mod,
      subtopics: mod.subtopics.map(sub => ({
        ...sub,
        provisions: sub.provisions.map(p =>
          p.matchStatus !== 'exact_duplicate' ? { ...p, approved: true } : p
        )
      }))
    })));
  };

  const rejectAll = () => {
    setDraftModules(prev => prev.map(mod => ({
      ...mod,
      subtopics: mod.subtopics.map(sub => ({
        ...sub,
        provisions: sub.provisions.map(p => ({ ...p, approved: false }))
      }))
    })));
  };

  const startEditProvision = (prov: DraftProvisionItem) => {
    setEditingProvId(prov.id);
    setEditBuf({
      title: prov.title,
      content: prov.content,
      conditions: prov.conditions.join('\n'),
      eligibilityRequirements: prov.eligibilityRequirements.join('\n'),
      exceptions: prov.exceptions.join('\n'),
      keywords: prov.keywords.join(', '),
      sourcePageNumber: prov.sourcePageNumber
    });
  };

  const saveEditProvision = (modId: string, subId: string, provId: string) => {
    setDraftModules(prev => prev.map(mod => {
      if (mod.id !== modId) return mod;
      return {
        ...mod,
        subtopics: mod.subtopics.map(sub => {
          if (sub.id !== subId) return sub;
          return {
            ...sub,
            provisions: sub.provisions.map(p => {
              if (p.id !== provId) return p;
              const pageNum = Math.max(1, Number(editBuf.sourcePageNumber) || p.sourcePageNumber);
              return {
                ...p,
                title: editBuf.title.trim() || p.title,
                content: editBuf.content.trim() || p.content,
                conditions: editBuf.conditions.split('\n').map(s => s.trim()).filter(Boolean),
                eligibilityRequirements: editBuf.eligibilityRequirements.split('\n').map(s => s.trim()).filter(Boolean),
                exceptions: editBuf.exceptions.split('\n').map(s => s.trim()).filter(Boolean),
                keywords: editBuf.keywords.split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
                sourcePageNumber: pageNum,
                pageNumbers: [pageNum],
                edited: true
              };
            })
          };
        })
      };
    }));
    setEditingProvId(null);
  };

  const handleCommitApproved = async () => {
    if (reviewStats.approvedCount === 0 || isCommitting) return;
    setIsCommitting(true);
    try {
      const res = await fetch('/api/admin/commit-modular-policies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentId,
          fileName,
          policyType,
          text: extractedText,
          pages,
          draftModules
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Could not save approved modular policies.');
      }
      onUpdatePolicies(data.policies);
      setCommitStats({ addedCount: data.addedCount || 0, updatedCount: data.updatedCount || 0 });
      setStep('done');
    } catch (err: any) {
      alert(err?.message || 'Failed to save modular policies.');
    } finally {
      setIsCommitting(false);
    }
  };

  const sourcePageData = useMemo(() => {
    if (sourcePreviewPage === null) return null;
    return pages.find(p => p.pageNumber === sourcePreviewPage) || null;
  }, [pages, sourcePreviewPage]);

  return (
    <div className="flex flex-col gap-6 p-1">

      {/* Step indicator */}
      <div className="flex flex-wrap gap-x-4 gap-y-2 select-none">
        {(['select-type', 'drop-file', 'preview-text', 'analyzing', 'review', 'done'] as UploadStep[]).map((s, i, arr) => (
          <React.Fragment key={s}>
            <StepIndicator current={step} step={s} label={
              s === 'select-type' ? 'Select Type' :
              s === 'drop-file'   ? 'Upload File' :
              s === 'preview-text'? 'Preview Text':
              s === 'analyzing'   ? 'Modular AI'  :
              s === 'review'      ? 'Review Diff' : 'Done'
            } />
            {i < arr.length - 1 && <span className="text-slate-300 dark:text-slate-700 self-center text-xs">›</span>}
          </React.Fragment>
        ))}
      </div>

      {/* ── STEP 1: Select Policy Type ──────────────────────────────────────── */}
      {step === 'select-type' && (
        <div className="flex flex-col gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-1">Step 1 — Select Policy Type</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Choose whether this handbook contains <strong>Consultant</strong> or <strong>Employee</strong> policies.
              All extracted parent modules, subtopics, and provisions will be indexed under this policy book.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-4 max-w-md">
            {(['consultant', 'employee'] as PolicyRole[]).map(type => (
              <button
                key={type}
                id={`upload-type-${type}`}
                onClick={() => setPolicyType(type)}
                className={`flex flex-col items-center gap-3 p-5 rounded-xl border-2 transition-all cursor-pointer ${
                  policyType === type
                    ? type === 'consultant'
                      ? 'border-pink-400 bg-pink-50 dark:bg-pink-950/30'
                      : 'border-indigo-400 bg-indigo-50 dark:bg-indigo-950/30'
                    : 'border-slate-200 dark:border-slate-700 hover:border-pink-200 dark:hover:border-pink-800'
                }`}
              >
                {type === 'consultant'
                  ? <Briefcase className={`w-8 h-8 ${policyType === 'consultant' ? 'text-pink-500' : 'text-slate-400'}`} />
                  : <BookOpen  className={`w-8 h-8 ${policyType === 'employee'   ? 'text-indigo-500' : 'text-slate-400'}`} />}
                <div className="text-center">
                  <div className="font-semibold text-slate-800 dark:text-slate-100 capitalize">{type}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {type === 'consultant' ? 'Shadow teachers, contractual' : 'Permanent staff, clinical leads'}
                  </div>
                </div>
                {policyType === type && <Check className={`w-4 h-4 ${type === 'consultant' ? 'text-pink-500' : 'text-indigo-500'}`} />}
              </button>
            ))}
          </div>
          <button
            id="upload-continue-to-file"
            onClick={() => setStep('drop-file')}
            className="self-start px-5 py-2.5 rounded-lg bg-pink-500 hover:bg-pink-600 text-white font-semibold text-sm transition-colors"
          >
            Continue →
          </button>
        </div>
      )}

      {/* ── STEP 2: Drop File ────────────────────────────────────────────────── */}
      {step === 'drop-file' && (
        <div className="flex flex-col gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-1">Step 2 — Upload Policy Document</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Uploading as <strong className={policyType === 'consultant' ? 'text-pink-500' : 'text-indigo-500'}>{policyType}</strong> policy.
              Supported: PDF, DOCX, TXT · Max {MAX_FILE_MB} MB
            </p>
          </div>

          <div
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => !uploadLoading && fileInputRef.current?.click()}
            className={`flex flex-col items-center justify-center gap-4 p-10 rounded-xl border-2 border-dashed cursor-pointer transition-all ${
              dragging
                ? 'border-pink-400 bg-pink-50 dark:bg-pink-950/20 scale-[1.01]'
                : 'border-slate-300 dark:border-slate-600 hover:border-pink-300 dark:hover:border-pink-700 bg-slate-50 dark:bg-slate-800/50'
            } ${uploadLoading ? 'pointer-events-none opacity-70' : ''}`}
          >
            {uploadLoading ? (
              <>
                <Loader2 className="w-10 h-10 text-pink-400 animate-spin" />
                <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Extracting text &amp; page structure…</p>
              </>
            ) : (
              <>
                <Upload className={`w-10 h-10 transition-colors ${dragging ? 'text-pink-500' : 'text-slate-400'}`} />
                <div className="text-center">
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Drag &amp; drop your file here</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">or click to browse</p>
                </div>
                <div className="flex gap-2">
                  {ALLOWED_EXTS.map(ext => (
                    <span key={ext} className="text-xs px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 font-mono">{ext}</span>
                  ))}
                </div>
              </>
            )}
            <input
              ref={fileInputRef}
              id="policy-file-input"
              type="file"
              accept=".pdf,.docx,.txt"
              className="hidden"
              onChange={onFileInput}
            />
          </div>

          {uploadError && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />{uploadError}
            </div>
          )}

          <button onClick={() => setStep('select-type')} className="self-start text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 underline">
            ← Change policy type
          </button>
        </div>
      )}

      {/* ── STEP 3: Preview Extracted Text ──────────────────────────────────── */}
      {step === 'preview-text' && (
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-1">Step 3 — Review Extracted Text</h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">Verify the extracted text and page count before running modular AI analysis.</p>
            </div>
            <button onClick={handleReset} className="text-xs text-slate-400 hover:text-red-500 flex items-center gap-1 shrink-0">
              <RotateCcw className="w-3 h-3" /> Start over
            </button>
          </div>

          <div className="flex items-center gap-3 px-4 py-3 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
            <FileText className="w-5 h-5 text-slate-500 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate">{fileName}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {pageCount} {pageCount === 1 ? 'page' : 'pages'} · {wordCount.toLocaleString()} words · {extractedText.length.toLocaleString()} chars
                {extractedText.length > 60000 ? (
                  <span className="ml-2 text-emerald-600 dark:text-emerald-400 font-medium">
                    (Long document will be processed completely in chunked passes)
                  </span>
                ) : (
                  <span className="ml-2 text-emerald-600 dark:text-emerald-400 font-medium">
                    (Single-pass modular extraction + duplicate check)
                  </span>
                )}
              </p>
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
              policyType === 'consultant'
                ? 'bg-pink-100 text-pink-600 dark:bg-pink-900/40 dark:text-pink-300'
                : 'bg-indigo-100 text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-300'
            }`}>{policyType}</span>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
            <div className="flex items-center justify-between px-3 py-2 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">Extracted Text Preview</span>
              <button onClick={() => setShowFullText(p => !p)} className="flex items-center gap-1 text-xs text-pink-500 hover:text-pink-600">
                {showFullText ? <><EyeOff className="w-3.5 h-3.5" /> Collapse</> : <><Eye className="w-3.5 h-3.5" /> Show full</>}
              </button>
            </div>
            <pre className={`text-xs text-slate-700 dark:text-slate-300 p-4 whitespace-pre-wrap font-mono bg-white dark:bg-slate-900 overflow-auto transition-all ${showFullText ? 'max-h-[600px]' : 'max-h-48'}`}>
              {extractedText}
            </pre>
          </div>

          {isQuotaExceeded ? (
            <div className="flex flex-col gap-2 p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 text-sm">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                Gemini API Quota Limit Reached (HTTP 429)
              </div>
              <p className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
                {analysisError || 'Your Gemini API quota or rate limit has been exceeded. Document analysis was stopped immediately to prevent consuming quota.'}
              </p>
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                You can retry manually when your Gemini API quota resets. Previously approved policies remain completely unaffected.
              </p>
            </div>
          ) : analysisError ? (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />{analysisError}
            </div>
          ) : null}

          <div className="flex items-center gap-3">
            <button
              id="upload-analyze-btn"
              type="button"
              disabled={isAnalyzing}
              onClick={handleAnalyze}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-white font-semibold text-sm transition-all shadow-sm ${
                isAnalyzing
                  ? 'bg-slate-400 cursor-not-allowed opacity-75'
                  : 'bg-gradient-to-r from-pink-500 to-violet-500 hover:from-pink-600 hover:to-violet-600'
              }`}
            >
              {isAnalyzing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Extracting Modular Policies...
                </>
              ) : isQuotaExceeded ? (
                <>
                  <RotateCcw className="w-4 h-4" /> Retry Analysis Manually
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" /> Extract Modular Policies with AI
                </>
              )}
            </button>
            <button
              type="button"
              disabled={isAnalyzing}
              onClick={() => { setStep('drop-file'); setUploadError(''); }}
              className="text-sm text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 underline disabled:opacity-50"
            >
              Upload a different file
            </button>
          </div>
        </div>
      )}

      {/* ── STEP 4: Analyzing ───────────────────────────────────────────────── */}
      {step === 'analyzing' && (
        <div className="flex flex-col items-center gap-6 py-12">
          <div className="relative">
            <div className="w-16 h-16 rounded-full border-4 border-pink-100 dark:border-pink-950 border-t-pink-500 animate-spin" />
            <Sparkles className="absolute inset-0 m-auto w-6 h-6 text-pink-400" />
          </div>
          <div className="text-center">
            <p className="text-base font-semibold text-slate-700 dark:text-slate-200">Gemini is performing modular policy extraction…</p>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Discovering parent modules, subtopics, conditions, eligibility, exceptions, and comparing against existing rules
            </p>
          </div>
        </div>
      )}

      {/* ── STEP 5: Hierarchical Review & Duplicate Diff ────────────────────── */}
      {step === 'review' && (
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-1">
                Step 5 — Review Modular Extractions &amp; Changes
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Extracted from <strong>{fileName}</strong> ({pageCount} pages): {reviewStats.totalModules} parent modules, {reviewStats.totalSubtopics} subtopics, {reviewStats.totalProvisions} provisions.
              </p>
            </div>
            <button onClick={handleReset} className="text-xs text-slate-400 hover:text-red-500 flex items-center gap-1 shrink-0">
              <RotateCcw className="w-3 h-3" /> Start over
            </button>
          </div>

          {documentDuplicate && (
            <div className={`flex items-start gap-2.5 p-3.5 rounded-xl border text-xs ${
              documentDuplicate.status === 'exact_duplicate'
                ? 'bg-slate-100 dark:bg-slate-800/80 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                : documentDuplicate.status === 'partial_update' || documentDuplicate.status === 'similar_document'
                ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
            }`}>
              <CopyCheck className="w-4 h-4 mt-0.5 shrink-0" />
              <div>
                <div className="font-bold">
                  {documentDuplicate.status === 'exact_duplicate'
                    ? 'Exact Duplicate Document Detected — No New Policy Content Found'
                    : documentDuplicate.status === 'partial_update'
                    ? 'Updated / Partially Overlapping Document Detected'
                    : documentDuplicate.status === 'similar_document'
                    ? 'Similar Document Found in Knowledge Base'
                    : 'New Policy Document'}
                </div>
                <p className="mt-0.5 opacity-90">{documentDuplicate.message}</p>
              </div>
            </div>
          )}

          {(wasTruncated || Boolean(warningMessage)) && (
            <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-xs">
              <Info className="w-4 h-4 shrink-0" />
              {warningMessage || 'The document analysis was partially incomplete due to an error in processing some sections.'}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {([
                { key: 'all', label: `All (${reviewStats.totalProvisions})` },
                { key: 'new', label: `New (${reviewStats.newCount})` },
                { key: 'modified', label: `Modified (${reviewStats.modifiedCount})` },
                { key: 'conflict', label: `Conflicts (${reviewStats.conflictCount})` },
                { key: 'exact_duplicate', label: `Duplicates (${reviewStats.duplicateCount})` }
              ] as { key: ReviewFilter; label: string }[]).map(f => (
                <button
                  key={f.key}
                  onClick={() => setReviewFilter(f.key)}
                  className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                    reviewFilter === f.key
                      ? 'bg-pink-600 text-white'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={approveAllNew}
                disabled={reviewStats.newCount === 0}
                className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 font-semibold disabled:opacity-40"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Approve All New ({reviewStats.newCount})
              </button>
              {(reviewStats.modifiedCount > 0 || reviewStats.conflictCount > 0) && (
                <button
                  onClick={approveAllActionable}
                  className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 font-semibold"
                >
                  <Check className="w-3.5 h-3.5" /> Approve New &amp; Updates
                </button>
              )}
              <button
                onClick={rejectAll}
                className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-rose-100 hover:bg-rose-200 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 font-semibold"
              >
                <XCircle className="w-3.5 h-3.5" /> Reject All
              </button>
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                {reviewStats.approvedCount} / {reviewStats.totalProvisions} approved
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-4">
            {draftModules.map(mod => {
              const visibleSubtopics = mod.subtopics
                .map(sub => ({
                  ...sub,
                  provisions: sub.provisions.filter(p => reviewFilter === 'all' || p.matchStatus === reviewFilter)
                }))
                .filter(sub => sub.provisions.length > 0);

              if (visibleSubtopics.length === 0) return null;

              const isModExpanded = expandedModules[mod.id] !== false;
              return (
                <div key={mod.id} className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
                  <div
                    onClick={() => setExpandedModules(prev => ({ ...prev, [mod.id]: !isModExpanded }))}
                    className="flex items-center justify-between gap-3 px-4 py-3.5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 cursor-pointer"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Layers className="w-4 h-4 text-pink-500 mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-bold text-slate-900 dark:text-white">{mod.title}</h4>
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-pink-100 dark:bg-pink-950/60 text-pink-700 dark:text-pink-300 font-semibold">
                            Page {mod.pageNumber}
                          </span>
                          {mod.matchedModuleId && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-medium">
                              Matches Existing Module
                            </span>
                          )}
                          <ConfidenceBadge score={mod.confidence} />
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">{mod.summary}</p>
                      </div>
                    </div>
                    <button type="button" className="p-1 text-slate-400 hover:text-slate-600">
                      {isModExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>

                  {isModExpanded && (
                    <div className="p-3 sm:p-4 space-y-3">
                      {visibleSubtopics.map(sub => {
                        const isSubExpanded = expandedSubtopics[sub.id] !== false;
                        return (
                          <div key={sub.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 overflow-hidden">
                            <div
                              onClick={() => setExpandedSubtopics(prev => ({ ...prev, [sub.id]: !isSubExpanded }))}
                              className="flex items-center justify-between px-3.5 py-2.5 bg-slate-100/70 dark:bg-slate-800/40 cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {sub.code && (
                                  <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-white dark:bg-slate-800 text-pink-600 dark:text-pink-400 border border-slate-200 dark:border-slate-700">
                                    {sub.code}
                                  </span>
                                )}
                                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">{sub.title}</span>
                                <span className="text-[11px] text-slate-400">({sub.provisions.length})</span>
                              </div>
                              {isSubExpanded ? <ChevronUp className="w-3.5 h-3.5 text-slate-400" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-400" />}
                            </div>

                            {isSubExpanded && (
                              <div className="p-3 space-y-2.5">
                                {sub.provisions.map(prov => {
                                  const isEditing = editingProvId === prov.id;
                                  return (
                                    <div
                                      key={prov.id}
                                      className={`rounded-xl border p-3.5 transition-all ${
                                        prov.approved
                                          ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/40 dark:bg-emerald-950/10'
                                          : prov.matchStatus === 'exact_duplicate'
                                          ? 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 opacity-85'
                                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                                      }`}
                                    >
                                      <div className="flex flex-wrap items-start justify-between gap-2">
                                        <div className="flex items-start gap-2.5 flex-1 min-w-0">
                                          <button
                                            type="button"
                                            onClick={() => toggleProvisionApprove(mod.id, sub.id, prov.id)}
                                            title={prov.approved ? 'Reject provision' : 'Approve provision'}
                                            className={`mt-0.5 w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                                              prov.approved
                                                ? 'bg-emerald-500 border-emerald-500 text-white'
                                                : 'border-slate-300 dark:border-slate-600 hover:border-emerald-400'
                                            }`}
                                          >
                                            {prov.approved && <Check className="w-3 h-3" />}
                                          </button>
                                          <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-center gap-1.5">
                                              <span className="text-xs font-bold text-slate-900 dark:text-white">{prov.title}</span>
                                              <MatchStatusBadge status={prov.matchStatus} />
                                              <span className="text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                                Original Page {prov.sourcePageNumber}
                                              </span>
                                              {prov.edited && (
                                                <span className="text-[10px] font-semibold text-violet-600 dark:text-violet-400">(edited)</span>
                                              )}
                                            </div>
                                          </div>
                                        </div>

                                        <div className="flex items-center gap-1 shrink-0">
                                          {pages.length > 0 && (
                                            <button
                                              type="button"
                                              onClick={() => setSourcePreviewPage(prov.sourcePageNumber)}
                                              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-pink-600 dark:text-pink-400 hover:bg-pink-50 dark:hover:bg-pink-950/30"
                                              title="View original page text"
                                            >
                                              <FileSearch className="w-3.5 h-3.5" />
                                              <span>Source</span>
                                            </button>
                                          )}
                                          {isEditing ? (
                                            <>
                                              <button type="button" onClick={() => saveEditProvision(mod.id, sub.id, prov.id)} className="p-1.5 rounded-md text-emerald-600 hover:bg-emerald-100"><Save className="w-3.5 h-3.5" /></button>
                                              <button type="button" onClick={() => setEditingProvId(null)} className="p-1.5 rounded-md text-slate-400 hover:bg-slate-100"><X className="w-3.5 h-3.5" /></button>
                                            </>
                                          ) : (
                                            <button type="button" onClick={() => startEditProvision(prov)} className="p-1.5 rounded-md text-slate-400 hover:text-violet-500 hover:bg-violet-50 dark:hover:bg-violet-950/30" title="Edit provision">
                                              <Edit3 className="w-3.5 h-3.5" />
                                            </button>
                                          )}
                                        </div>
                                      </div>

                                      {(prov.conflictReason || prov.ambiguityFlag) && (
                                        <div className="mt-2 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-200 flex items-start gap-1.5">
                                          <GitCompare className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                                          <span>{prov.conflictReason || prov.ambiguityFlag}</span>
                                        </div>
                                      )}

                                      {prov.previousProvision && (prov.matchStatus === 'modified' || prov.matchStatus === 'conflict') && !isEditing && (
                                        <div className="mt-2.5 grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px]">
                                          <div className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                                            <div className="font-bold text-slate-600 dark:text-slate-300 mb-1">
                                              Previous Active (v{prov.previousProvision.version} · Page {prov.previousProvision.sourcePageNumber})
                                            </div>
                                            <p className="whitespace-pre-wrap text-slate-600 dark:text-slate-400 font-mono leading-relaxed">
                                              {prov.previousProvision.content}
                                            </p>
                                          </div>
                                          <div className="p-2.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800">
                                            <div className="font-bold text-amber-800 dark:text-amber-300 mb-1">
                                              Uploaded Update (Page {prov.sourcePageNumber})
                                            </div>
                                            <p className="whitespace-pre-wrap text-slate-800 dark:text-slate-200 font-mono leading-relaxed">
                                              {prov.content}
                                            </p>
                                          </div>
                                        </div>
                                      )}

                                      {isEditing ? (
                                        <div className="mt-3 space-y-2.5 text-xs">
                                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                            <div className="sm:col-span-2">
                                              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Provision Title</label>
                                              <input
                                                value={editBuf.title}
                                                onChange={e => setEditBuf(b => ({ ...b, title: e.target.value }))}
                                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                              />
                                            </div>
                                            <div>
                                              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Original Page #</label>
                                              <input
                                                type="number"
                                                min={1}
                                                value={editBuf.sourcePageNumber}
                                                onChange={e => setEditBuf(b => ({ ...b, sourcePageNumber: Number(e.target.value) }))}
                                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                              />
                                            </div>
                                          </div>
                                          <div>
                                            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Detailed Provision Content</label>
                                            <textarea
                                              rows={4}
                                              value={editBuf.content}
                                              onChange={e => setEditBuf(b => ({ ...b, content: e.target.value }))}
                                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                                            />
                                          </div>
                                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                            <div>
                                              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Eligibility (1 per line)</label>
                                              <textarea
                                                rows={2}
                                                value={editBuf.eligibilityRequirements}
                                                onChange={e => setEditBuf(b => ({ ...b, eligibilityRequirements: e.target.value }))}
                                                className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                              />
                                            </div>
                                            <div>
                                              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Conditions (1 per line)</label>
                                              <textarea
                                                rows={2}
                                                value={editBuf.conditions}
                                                onChange={e => setEditBuf(b => ({ ...b, conditions: e.target.value }))}
                                                className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                              />
                                            </div>
                                            <div>
                                              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Exceptions (1 per line)</label>
                                              <textarea
                                                rows={2}
                                                value={editBuf.exceptions}
                                                onChange={e => setEditBuf(b => ({ ...b, exceptions: e.target.value }))}
                                                className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                              />
                                            </div>
                                          </div>
                                          <div>
                                            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Keywords (comma-separated)</label>
                                            <input
                                              value={editBuf.keywords}
                                              onChange={e => setEditBuf(b => ({ ...b, keywords: e.target.value }))}
                                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                            />
                                          </div>
                                        </div>
                                      ) : (
                                        <>
                                          {(!prov.previousProvision || prov.matchStatus === 'new' || prov.matchStatus === 'exact_duplicate') && (
                                            <p className="mt-2 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                                              {prov.content}
                                            </p>
                                          )}
                                          {(prov.eligibilityRequirements.length > 0 || prov.conditions.length > 0 || prov.exceptions.length > 0) && (
                                            <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                                              {prov.eligibilityRequirements.length > 0 && (
                                                <div className="p-2 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-900/40">
                                                  <span className="font-bold text-indigo-700 dark:text-indigo-300 block mb-0.5">Eligibility</span>
                                                  <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 space-y-0.5">
                                                    {prov.eligibilityRequirements.map((item, i) => <li key={i}>{item}</li>)}
                                                  </ul>
                                                </div>
                                              )}
                                              {prov.conditions.length > 0 && (
                                                <div className="p-2 rounded-lg bg-pink-50/70 dark:bg-pink-950/20 border border-pink-100 dark:border-pink-900/40">
                                                  <span className="font-bold text-pink-700 dark:text-pink-300 block mb-0.5">Conditions</span>
                                                  <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 space-y-0.5">
                                                    {prov.conditions.map((item, i) => <li key={i}>{item}</li>)}
                                                  </ul>
                                                </div>
                                              )}
                                              {prov.exceptions.length > 0 && (
                                                <div className="p-2 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/40">
                                                  <span className="font-bold text-amber-700 dark:text-amber-300 block mb-0.5">Exceptions</span>
                                                  <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 space-y-0.5">
                                                    {prov.exceptions.map((item, i) => <li key={i}>{item}</li>)}
                                                  </ul>
                                                </div>
                                              )}
                                            </div>
                                          )}
                                          {prov.keywords.length > 0 && (
                                            <div className="mt-2 flex flex-wrap gap-1">
                                              {prov.keywords.map((kw, i) => (
                                                <span key={i} className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                                                  {kw}
                                                </span>
                                              ))}
                                            </div>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              id="upload-add-approved-btn"
              onClick={handleCommitApproved}
              disabled={reviewStats.approvedCount === 0 || isCommitting}
              className={`flex items-center gap-2 px-6 py-2.5 rounded-lg font-semibold text-sm transition-all ${
                reviewStats.approvedCount > 0 && !isCommitting
                  ? 'bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 text-white shadow-sm'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed'
              }`}
            >
              {isCommitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              <span>
                {isCommitting
                  ? 'Saving to Knowledge Base...'
                  : `Commit ${reviewStats.approvedCount > 0 ? reviewStats.approvedCount : ''} Approved Provision${reviewStats.approvedCount === 1 ? '' : 's'}`}
              </span>
            </button>
            {reviewStats.approvedCount === 0 && (
              <p className="text-xs text-slate-400">
                {reviewStats.newCount === 0 && reviewStats.modifiedCount === 0 && reviewStats.conflictCount === 0
                  ? 'All detected provisions already exist in the policy knowledge base (no duplicates will be created).'
                  : 'Approve at least one new or modified provision above to update the policy library.'}
              </p>
            )}
          </div>
        </div>
      )}

      {/* ── STEP 6: Done ─────────────────────────────────────────────────────── */}
      {step === 'done' && (
        <div className="flex flex-col items-center gap-6 py-10">
          <div className="w-16 h-16 rounded-full bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center">
            <CheckCircle2 className="w-9 h-9 text-emerald-500" />
          </div>
          <div className="text-center">
            <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">
              Modular Knowledge Base Updated!
            </h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Added <strong>{commitStats.addedCount}</strong> new provision{commitStats.addedCount === 1 ? '' : 's'} and updated{' '}
              <strong>{commitStats.updatedCount}</strong> existing provision{commitStats.updatedCount === 1 ? '' : 's'} (with version history preserved).
              The chatbot and Document Viewer will use them immediately.
            </p>
          </div>
          <button
            id="upload-upload-another-btn"
            onClick={handleReset}
            className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-pink-500 hover:bg-pink-600 text-white font-semibold text-sm transition-colors"
          >
            <Upload className="w-4 h-4" /> Upload Another Document
          </button>
        </div>
      )}

      {/* Original Source Page Preview Modal */}
      {sourcePreviewPage !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-2xl max-h-[80vh] flex flex-col bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  Original Source — {fileName}
                </h4>
                <p className="text-xs text-pink-600 dark:text-pink-400">Page {sourcePreviewPage} of {pageCount}</p>
              </div>
              <button onClick={() => setSourcePreviewPage(null)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto text-xs font-mono whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-slate-200">
              {sourcePageData ? sourcePageData.text : 'Original page text unavailable.'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
