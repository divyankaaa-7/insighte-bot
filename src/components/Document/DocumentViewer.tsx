import React, { useState, useMemo, useEffect } from 'react';
import {
  BookOpen,
  Search,
  Briefcase,
  UserCheck,
  Lock,
  Printer,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  FileText,
  Layers,
  Highlighter,
  X
} from 'lucide-react';
import { PolicyCategory, PolicyCitation, PolicyDocumentRecord, PolicyRole } from '../../types';
import { hydrateCategoryStructure } from '../../utils/policyHierarchy';

interface DocumentViewerProps {
  policies: PolicyCategory[];
  currentRole: PolicyRole | 'admin';
  isEmployeeVerified: boolean;
  employeeId?: string;
  citationTarget?: PolicyCitation | null;
  onClearCitationTarget?: () => void;
  onOpenEmployeeModal: (msg?: string) => void;
  onRoleChange: (role: PolicyRole | 'admin') => void;
}

function renderHighlightedText(text: string, highlightPhrase?: string): React.ReactNode {
  const phrase = (highlightPhrase || '').trim();
  if (!phrase || phrase.length < 4) return text;

  const lowerText = text.toLowerCase();
  const lowerPhrase = phrase.toLowerCase();
  const idx = lowerText.indexOf(lowerPhrase);
  if (idx >= 0) {
    return (
      <>
        {text.slice(0, idx)}
        <mark className="bg-amber-200 dark:bg-amber-700/70 text-slate-900 dark:text-white px-1 rounded-xs">
          {text.slice(idx, idx + phrase.length)}
        </mark>
        {text.slice(idx + phrase.length)}
      </>
    );
  }

  // Fallback: highlight key multi-char words from phrase
  const words = Array.from(new Set(phrase.split(/\s+/).filter(w => w.length >= 5))).slice(0, 6);
  if (words.length === 0) return text;
  const escaped = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="bg-amber-200/80 dark:bg-amber-700/60 text-slate-900 dark:text-white px-0.5 rounded-xs">
        {part}
      </mark>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    )
  );
}

export const DocumentViewer: React.FC<DocumentViewerProps> = ({
  policies,
  currentRole,
  isEmployeeVerified,
  employeeId = '',
  citationTarget = null,
  onClearCitationTarget,
  onOpenEmployeeModal
}) => {
  const [selectedBook, setSelectedBook] = useState<PolicyRole>(
    citationTarget?.policyType || (currentRole === 'admin' ? 'employee' : currentRole)
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPageId, setSelectedPageId] = useState<string>(citationTarget?.categoryId || '');
  const [viewMode, setViewMode] = useState<'original' | 'modular'>(citationTarget ? 'original' : 'modular');

  const [loadedDocument, setLoadedDocument] = useState<PolicyDocumentRecord | null>(null);
  const [documentLoading, setDocumentLoading] = useState(false);
  const [documentError, setDocumentError] = useState('');
  const [originalPageNumber, setOriginalPageNumber] = useState<number>(citationTarget?.pageNumber || 1);
  const [activeProvisionId, setActiveProvisionId] = useState<string | null>(citationTarget?.provisionId || null);
  const [activeHighlightText, setActiveHighlightText] = useState<string>(citationTarget?.highlightText || '');

  // Lock employee policy if not verified (admin has full access)
  const isEmployeeLocked = selectedBook === 'employee' && !isEmployeeVerified && currentRole !== 'admin';

  const bookPolicies = useMemo(() => {
    return policies
      .filter(p => p.policyType === selectedBook)
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map(hydrateCategoryStructure);
  }, [policies, selectedBook]);

  const activeCategory = useMemo(() => {
    if (bookPolicies.length === 0) return null;
    const found = bookPolicies.find(p => p.id === selectedPageId);
    return found || bookPolicies[0];
  }, [bookPolicies, selectedPageId]);

  const fetchDocumentById = async (docId: string, targetPage: number) => {
    setDocumentLoading(true);
    setDocumentError('');
    try {
      const params = new URLSearchParams({
        role: currentRole,
        employeeId
      });
      const res = await fetch(`/api/documents/${encodeURIComponent(docId)}?${params.toString()}`);
      const data = await res.json();
      if (!res.ok || !data.document) {
        throw new Error(data.message || 'Could not load original document pages.');
      }
      setLoadedDocument(data.document as PolicyDocumentRecord);
      setOriginalPageNumber(targetPage);
    } catch (err: any) {
      setDocumentError(err?.message || 'Could not load original document pages.');
      setLoadedDocument(null);
    } finally {
      setDocumentLoading(false);
    }
  };

  // Respond whenever a chat citation is clicked
  useEffect(() => {
    if (!citationTarget) return;
    setSelectedBook(citationTarget.policyType);
    setSelectedPageId(citationTarget.categoryId || citationTarget.moduleId || '');
    setActiveProvisionId(citationTarget.provisionId || null);
    setActiveHighlightText(citationTarget.highlightText || citationTarget.provisionTitle || '');
    setOriginalPageNumber(citationTarget.pageNumber || 1);
    setViewMode('original');

    if (citationTarget.documentId) {
      void fetchDocumentById(citationTarget.documentId, citationTarget.pageNumber || 1);
    }
  }, [citationTarget]);

  // Keep loadedDocument synced when switching to a category in original view
  useEffect(() => {
    if (viewMode === 'original' && activeCategory?.documentId) {
      if (!loadedDocument || loadedDocument.id !== activeCategory.documentId) {
        const page = citationTarget?.categoryId === activeCategory.id
          ? citationTarget.pageNumber
          : activeCategory.sourcePageNumber ?? activeCategory.pageNumber;
        void fetchDocumentById(activeCategory.documentId, page);
      }
    }
  }, [viewMode, activeCategory?.id, activeCategory?.documentId]);

  // Keyword search across full document & provisions
  const searchResults = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase().trim();
    return bookPolicies.filter(p => {
      const provMatch = (p.subtopics || []).some(sub =>
        sub.title.toLowerCase().includes(q) ||
        sub.provisions.some(prov =>
          prov.title.toLowerCase().includes(q) ||
          prov.content.toLowerCase().includes(q) ||
          prov.keywords.some(k => k.toLowerCase().includes(q))
        )
      );
      return (
        provMatch ||
        p.title.toLowerCase().includes(q) ||
        p.summary.toLowerCase().includes(q) ||
        p.content.toLowerCase().includes(q) ||
        p.keywords.some(k => k.toLowerCase().includes(q))
      );
    });
  }, [bookPolicies, searchQuery]);

  const activeOriginalPage = useMemo(() => {
    if (!loadedDocument || loadedDocument.pages.length === 0) return null;
    return (
      loadedDocument.pages.find(p => p.pageNumber === originalPageNumber) ||
      loadedDocument.pages[0]
    );
  }, [loadedDocument, originalPageNumber]);

  const handleOpenSourcePage = (docId: string | undefined, page: number, highlight?: string, provId?: string) => {
    setOriginalPageNumber(page);
    setActiveHighlightText(highlight || '');
    setActiveProvisionId(provId || null);
    setViewMode('original');
    if (docId) {
      void fetchDocumentById(docId, page);
    }
  };

  return (
    <div className="h-full min-h-0 w-full overflow-y-auto p-2 sm:p-6 space-y-6">

      {/* Top Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">

        {/* Policy Book Toggle: Consultant vs Employee */}
        <div className="flex items-center space-x-2">
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl border border-slate-200 dark:border-slate-700">
            <button
              onClick={() => {
                setSelectedBook('consultant');
                setSelectedPageId('');
                setLoadedDocument(null);
              }}
              className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
                selectedBook === 'consultant'
                  ? 'bg-white dark:bg-slate-700 text-pink-600 dark:text-pink-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Briefcase className="w-4 h-4" />
              <span>Consultant Policy Handbook</span>
            </button>

            <button
              onClick={() => {
                if (!isEmployeeVerified && currentRole !== 'admin') {
                  onOpenEmployeeModal('Please enter your Employee ID to unlock the Employee Service Manual.');
                } else {
                  setSelectedBook('employee');
                  setSelectedPageId('');
                  setLoadedDocument(null);
                }
              }}
              className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
                selectedBook === 'employee'
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {isEmployeeVerified || currentRole === 'admin' ? (
                <UserCheck className="w-4 h-4 text-emerald-500" />
              ) : (
                <Lock className="w-4 h-4" />
              )}
              <span>Employee Service Manual</span>
            </button>
          </div>
        </div>

        {/* View Toggle & Print */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs">
            <button
              onClick={() => setViewMode('modular')}
              className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                viewMode === 'modular'
                  ? 'bg-white dark:bg-slate-700 text-pink-600 dark:text-pink-300 shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Modular Provisions</span>
            </button>
            <button
              onClick={() => {
                if (activeCategory?.documentId) {
                  handleOpenSourcePage(
                    activeCategory.documentId,
                    activeCategory.sourcePageNumber ?? activeCategory.pageNumber,
                    activeHighlightText
                  );
                } else {
                  setViewMode('original');
                }
              }}
              className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                viewMode === 'original'
                  ? 'bg-white dark:bg-slate-700 text-pink-600 dark:text-pink-300 shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Original Document Pages</span>
            </button>
          </div>

          <button
            onClick={() => window.print()}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-300 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors"
          >
            <Printer className="w-3.5 h-3.5 text-blue-500" />
            <span>Print Current Section</span>
          </button>
        </div>
      </div>

      {/* Active Citation Banner */}
      {citationTarget && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <Highlighter className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              Viewing citation source: <strong>{citationTarget.documentName || citationTarget.sourceReference}</strong> — Page{' '}
              <strong>{citationTarget.pageNumber}</strong>
              {citationTarget.provisionTitle ? ` (${citationTarget.provisionTitle})` : ''}
            </span>
          </div>
          {onClearCitationTarget && (
            <button
              onClick={() => {
                setActiveHighlightText('');
                setActiveProvisionId(null);
                onClearCitationTarget();
              }}
              className="p-1 text-amber-700 dark:text-amber-300 hover:opacity-75"
              title="Clear citation highlight"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* If Employee Book is locked */}
      {isEmployeeLocked ? (
        <div className="p-12 text-center bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7" />
          </div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Employee Policy Access Restricted
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
            You are browsing as a Consultant. Full internal employee policies (permanent leave quotas, EPF, health insurance, annual increments) require a verified Insighte Employee ID.
          </p>
          <button
            onClick={() => onOpenEmployeeModal()}
            className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-linear-to-r from-pink-500 to-rose-600 text-white shadow-md shadow-pink-500/20 hover:opacity-95 transition-all"
          >
            Verify Employee ID
          </button>
        </div>
      ) : (
        <div className="space-y-6">

          {/* Keyword Search across entire Original Document */}
          <div className="p-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search keywords across all ${selectedBook} policies (e.g. leave, meltdown, POSH, invoicing, notice)...`}
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-xs focus:outline-hidden focus:ring-2 focus:ring-pink-500/50"
              />
            </div>

            {searchQuery && (
              <div className="mt-3 text-xs text-slate-500">
                Found {searchResults.length} section(s) matching "{searchQuery}"
              </div>
            )}
          </div>

          {/* Document Layout */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">

            {/* Left: Categorisation Index */}
            <div className="lg:col-span-4 space-y-2">
              <div className="text-xs font-bold text-slate-400 uppercase tracking-wider px-1 mb-2">
                Policy Document Index ({bookPolicies.length} Modules)
              </div>

              {(searchQuery ? searchResults : bookPolicies).map((cat) => {
                const isSelected = activeCategory?.id === cat.id;
                return (
                  <div
                    key={cat.id}
                    onClick={() => {
                      setSelectedPageId(cat.id);
                      setActiveProvisionId(null);
                      if (viewMode === 'original' && cat.documentId) {
                        void fetchDocumentById(cat.documentId, cat.sourcePageNumber ?? cat.pageNumber);
                      }
                    }}
                    className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex items-center justify-between ${
                      isSelected
                        ? 'bg-white dark:bg-slate-800 border-pink-500 shadow-md shadow-pink-500/10'
                        : 'bg-white/80 dark:bg-slate-900/80 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center space-x-3 min-w-0">
                      <div className={`w-8 h-8 rounded-xl flex items-center justify-center text-xs font-bold shrink-0 ${
                        isSelected
                          ? 'bg-pink-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                      }`}>
                        P.{cat.pageNumber}
                      </div>
                      <div className="min-w-0">
                        <h4 className={`text-xs font-bold truncate ${
                          isSelected ? 'text-pink-600 dark:text-pink-400' : 'text-slate-900 dark:text-white'
                        }`}>
                          {cat.title}
                        </h4>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1">
                          Original page {cat.sourcePageNumber ?? cat.pageNumber} · {cat.documentName || cat.summary}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  </div>
                );
              })}
            </div>

            {/* Right: Original Document Page View OR Modular Provisions View */}
            <div className="lg:col-span-8">
              {viewMode === 'original' ? (
                <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
                  {/* Original Document Header with Page Controls */}
                  <div className="p-4 sm:p-5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                        {loadedDocument?.fileName || activeCategory?.documentName || `${selectedBook.toUpperCase()} Policy Document`}
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Original Document Viewer · Page {activeOriginalPage?.pageNumber || originalPageNumber}
                        {loadedDocument ? ` of ${loadedDocument.pageCount}` : ''}
                      </p>
                    </div>

                    {loadedDocument && loadedDocument.pages.length > 1 && (
                      <div className="flex items-center gap-1.5 text-xs">
                        <button
                          onClick={() => {
                            const idx = loadedDocument.pages.findIndex(p => p.pageNumber === (activeOriginalPage?.pageNumber || originalPageNumber));
                            if (idx > 0) setOriginalPageNumber(loadedDocument.pages[idx - 1].pageNumber);
                          }}
                          disabled={!activeOriginalPage || loadedDocument.pages[0].pageNumber === activeOriginalPage.pageNumber}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 disabled:opacity-40"
                          title="Previous page"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <select
                          value={activeOriginalPage?.pageNumber || originalPageNumber}
                          onChange={e => setOriginalPageNumber(Number(e.target.value))}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold"
                        >
                          {loadedDocument.pages.map(p => (
                            <option key={p.pageNumber} value={p.pageNumber}>
                              Page {p.pageNumber}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => {
                            const idx = loadedDocument.pages.findIndex(p => p.pageNumber === (activeOriginalPage?.pageNumber || originalPageNumber));
                            if (idx >= 0 && idx < loadedDocument.pages.length - 1) {
                              setOriginalPageNumber(loadedDocument.pages[idx + 1].pageNumber);
                            }
                          }}
                          disabled={!activeOriginalPage || loadedDocument.pages[loadedDocument.pages.length - 1].pageNumber === activeOriginalPage.pageNumber}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 disabled:opacity-40"
                          title="Next page"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Page Body */}
                  <div className="p-5 sm:p-6">
                    {documentLoading ? (
                      <div className="py-12 text-center text-xs text-slate-500">
                        Loading original document page...
                      </div>
                    ) : activeOriginalPage ? (
                      <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap select-text">
                        {renderHighlightedText(activeOriginalPage.text, activeHighlightText)}
                      </div>
                    ) : activeCategory ? (
                      <div className="space-y-3">
                        {documentError && (
                          <p className="text-[11px] text-amber-600 dark:text-amber-400">{documentError}</p>
                        )}
                        <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap select-text">
                          {renderHighlightedText(activeCategory.content, activeHighlightText)}
                        </div>
                      </div>
                    ) : (
                      <div className="p-12 text-center text-xs text-slate-400">
                        No active policy document selected.
                      </div>
                    )}
                  </div>
                </div>
              ) : activeCategory ? (
                <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">

                  {/* Header */}
                  <div className="p-4 sm:p-5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center space-x-3">
                      <div className="px-3 py-1.5 rounded-xl bg-pink-100 dark:bg-pink-950/80 text-pink-700 dark:text-pink-300 font-bold text-xs border border-pink-200 dark:border-pink-800">
                        P.{activeCategory.pageNumber} · Original page {activeCategory.sourcePageNumber ?? activeCategory.pageNumber}
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                          {activeCategory.title}
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {activeCategory.documentName || `${selectedBook.toUpperCase()} OFFICIAL POLICY HANDBOOK`}
                        </p>
                      </div>
                    </div>

                    {activeCategory.documentId && (
                      <button
                        onClick={() =>
                          handleOpenSourcePage(
                            activeCategory.documentId,
                            activeCategory.sourcePageNumber ?? activeCategory.pageNumber,
                            activeHighlightText
                          )
                        }
                        className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-pink-600 hover:bg-pink-700 text-white transition-colors"
                      >
                        Open Original Page
                      </button>
                    )}
                  </div>

                  {/* Body Content */}
                  <div className="p-6 space-y-4">
                    <div className="p-3.5 rounded-2xl bg-pink-50/60 dark:bg-pink-950/20 border border-pink-100 dark:border-pink-900/30">
                      <span className="text-[10px] font-bold text-pink-700 dark:text-pink-300 uppercase tracking-wider block mb-1">
                        Module Summary
                      </span>
                      <p className="text-xs text-pink-900 dark:text-pink-200 italic leading-relaxed">
                        {activeCategory.summary}
                      </p>
                    </div>

                    {(activeCategory.subtopics?.length || 0) > 0 ? (
                      <div className="space-y-3">
                        {activeCategory.subtopics!.map((sub, sIdx) => (
                          <div key={sub.id} className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between">
                              <div className="flex items-center gap-2">
                                <ChevronDown className="w-3.5 h-3.5 text-pink-500" />
                                <span className="text-xs font-mono font-bold text-pink-600 dark:text-pink-400">
                                  {sub.code || `${activeCategory.pageNumber}.${sIdx + 1}`}
                                </span>
                                <span className="text-xs font-bold text-slate-900 dark:text-white">{sub.title}</span>
                              </div>
                            </div>
                            <div className="p-3.5 space-y-3">
                              {sub.provisions.map(prov => {
                                const isTarget = activeProvisionId === prov.id;
                                return (
                                  <div
                                    key={prov.id}
                                    className={`p-3.5 rounded-xl border space-y-2 ${
                                      isTarget
                                        ? 'border-amber-400 bg-amber-50/50 dark:bg-amber-950/20'
                                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'
                                    }`}
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <h5 className="text-xs font-bold text-slate-900 dark:text-white">{prov.title}</h5>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleOpenSourcePage(
                                            prov.documentId,
                                            prov.sourcePageNumber,
                                            prov.content.split(/\r?\n/)[0]?.slice(0, 120) || prov.title,
                                            prov.id
                                          )
                                        }
                                        className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-pink-100 dark:bg-pink-950/60 text-pink-700 dark:text-pink-300 hover:underline"
                                      >
                                        Jump to Page {prov.sourcePageNumber}
                                      </button>
                                    </div>
                                    <div className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-line leading-relaxed">
                                      {renderHighlightedText(prov.content, isTarget ? activeHighlightText : undefined)}
                                    </div>
                                    {(prov.eligibilityRequirements.length > 0 || prov.conditions.length > 0 || prov.exceptions.length > 0) && (
                                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                                        {prov.eligibilityRequirements.length > 0 && (
                                          <div className="p-2 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-900/40">
                                            <span className="font-bold text-indigo-700 dark:text-indigo-300 block mb-0.5">Eligibility</span>
                                            <ul className="list-disc list-inside text-slate-600 dark:text-slate-300">
                                              {prov.eligibilityRequirements.map((item, i) => <li key={i}>{item}</li>)}
                                            </ul>
                                          </div>
                                        )}
                                        {prov.conditions.length > 0 && (
                                          <div className="p-2 rounded-lg bg-pink-50/70 dark:bg-pink-950/20 border border-pink-100 dark:border-pink-900/40">
                                            <span className="font-bold text-pink-700 dark:text-pink-300 block mb-0.5">Conditions</span>
                                            <ul className="list-disc list-inside text-slate-600 dark:text-slate-300">
                                              {prov.conditions.map((item, i) => <li key={i}>{item}</li>)}
                                            </ul>
                                          </div>
                                        )}
                                        {prov.exceptions.length > 0 && (
                                          <div className="p-2 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/40">
                                            <span className="font-bold text-amber-700 dark:text-amber-300 block mb-0.5">Exceptions</span>
                                            <ul className="list-disc list-inside text-slate-600 dark:text-slate-300">
                                              {prov.exceptions.map((item, i) => <li key={i}>{item}</li>)}
                                            </ul>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-line select-text">
                        {activeCategory.content}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 pt-2">
                      <span className="text-[11px] text-slate-400 mr-1">Keywords:</span>
                      {activeCategory.keywords.map((kw, i) => (
                        <span
                          key={i}
                          className="px-2.5 py-0.5 rounded-lg text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-12 text-center bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
                  <BookOpen className="w-8 h-8 mx-auto mb-3 text-slate-300 dark:text-slate-600" />
                  <h3 className="text-sm font-bold text-slate-700 dark:text-slate-300">This policy book is empty</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">No active policies are available in this book.</p>
                </div>
              )}
            </div>

          </div>

        </div>
      )}

    </div>
  );
};
