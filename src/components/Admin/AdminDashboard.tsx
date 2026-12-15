import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { 
  Shield, 
  BookOpen, 
  Briefcase, 
  UserCheck, 
  Palette, 
  Search, 
  Plus, 
  Trash2, 
  Edit3, 
  Save, 
  RotateCcw, 
  FileUp, 
  Download, 
  Check, 
  AlertCircle, 
  ExternalLink,
  Highlighter,
  ChevronRight,
  Eye,
  LogOut,
  Undo2,
  MessageSquareText,
  RefreshCw,
  Upload,
  Archive,
  ChevronDown,
  Layers,
  History,
  FileSearch,
  X,
  Send
} from 'lucide-react';
import { LogoConfig, PolicyCategory, PolicyDocumentRecord, PolicyProvision, PolicyRole } from '../../types';
import { INITIAL_CONSULTANT_POLICIES, INITIAL_EMPLOYEE_POLICIES } from '../../data/defaultPolicies';
import { hydrateCategoryStructure } from '../../utils/policyHierarchy';
import { PolicyUploader } from './PolicyUploader';

interface ChatFeedback {
  id: string;
  role: PolicyRole | 'admin';
  question: string;
  answer: string;
  comment: string;
  rating: 'helpful' | 'not-helpful' | null;
  createdAt: string;
}

interface DeletedPolicyRecord {
  id: string;
  policy: PolicyCategory;
  originalPolicyType: PolicyRole;
  originalPageNumber: number;
  originalIndex: number;
  deletedAt: string;
}

interface AdminDashboardProps {
  policies: PolicyCategory[];
  onUpdatePolicies: (updated: PolicyCategory[]) => void;
  logoConfig: LogoConfig;
  onUpdateLogoConfig: (config: LogoConfig) => void;
  onLogout: () => void;
  onClose: () => void;
  initialSelectedCategory?: PolicyCategory | null;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  policies,
  onUpdatePolicies,
  logoConfig,
  onUpdateLogoConfig,
  onLogout,
  onClose,
  initialSelectedCategory
}) => {
  const [activeTab, setActiveTab] = useState<'consultant' | 'employee' | 'branding' | 'backup' | 'feedback' | 'upload' | 'recycle'>(
    initialSelectedCategory ? initialSelectedCategory.policyType : 'consultant'
  );
  const [chatFeedback, setChatFeedback] = useState<ChatFeedback[]>([]);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackError, setFeedbackError] = useState('');
  const [selectedFeedbackIds, setSelectedFeedbackIds] = useState<string[]>([]);
  const [sendingToDevs, setSendingToDevs] = useState(false);
  const [devSendNotice, setDevSendNotice] = useState('');
  const [isDevModalOpen, setIsDevModalOpen] = useState(false);
  const [savedDevelopers, setSavedDevelopers] = useState<Array<{ name: string; contact: string; email: string; link: string }>>(() => {
    try {
      const raw = localStorage.getItem('insighte_saved_developers');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [devName, setDevName] = useState('');
  const [devContact, setDevContact] = useState('');
  const [devEmail, setDevEmail] = useState('');
  const [devLink, setDevLink] = useState('');
  const [saveDevContact, setSaveDevContact] = useState(true);
  const [feedbackRoleTab, setFeedbackRoleTab] = useState<'consultant' | 'employee' | 'admin'>('consultant');
  const hasLoadedFeedback = useRef(false);

  // Selected category in active tab
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(
    initialSelectedCategory ? initialSelectedCategory.id : ''
  );

  // Editing state
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editPage, setEditPage] = useState<number>(1);
  const [editSummary, setEditSummary] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editKeywords, setEditKeywords] = useState('');

  // Search in full document
  const [searchQuery, setSearchQuery] = useState('');

  // Branding editor state
  const [tempLogo, setTempLogo] = useState<LogoConfig>({ ...logoConfig });
  const [savedNotice, setSavedNotice] = useState(false);

  // New Category Modal state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newPage, setNewPage] = useState<number>(1);
  const [newSummary, setNewSummary] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newKeywords, setNewKeywords] = useState('');
  const [selectedPolicyIds, setSelectedPolicyIds] = useState<string[]>([]);
  const [deletedPolicyEntries, setDeletedPolicyEntries] = useState<DeletedPolicyRecord[]>([]);
  const [recycleLoading, setRecycleLoading] = useState(false);
  const [recycleError, setRecycleError] = useState('');
  const [selectedDeletedIds, setSelectedDeletedIds] = useState<string[]>([]);
  const [expandedSidebarModules, setExpandedSidebarModules] = useState<Record<string, boolean>>({});
  const [collapsedSubtopics, setCollapsedSubtopics] = useState<Record<string, boolean>>({});
  const [detailViewMode, setDetailViewMode] = useState<'modular' | 'raw'>('modular');
  const [focusedSubtopicId, setFocusedSubtopicId] = useState<string | null>(null);
  const [focusedProvisionId, setFocusedProvisionId] = useState<string | null>(null);
  const [editingProv, setEditingProv] = useState<{ moduleId: string; subtopicId: string; provId: string } | null>(null);
  const [provForm, setProvForm] = useState({
    title: '',
    sourcePageNumber: 1,
    content: '',
    eligibility: '',
    conditions: '',
    exceptions: '',
    keywords: ''
  });
  const [historyModalProv, setHistoryModalProv] = useState<PolicyProvision | null>(null);
  const [sourceModal, setSourceModal] = useState<{
    documentName: string;
    pageNumber: number;
    text: string;
    loading: boolean;
  } | null>(null);

  // Undo history stack: each entry is a snapshot of policies before the change
  const MAX_HISTORY = 20;
  const [policyHistory, setPolicyHistory] = useState<PolicyCategory[][]>([]);
  const [undoNotice, setUndoNotice] = useState(false);

  const loadChatFeedback = useCallback(async () => {
    setFeedbackLoading(true);
    setFeedbackError('');
    try {
      const response = await fetch('/api/admin/feedback');
      if (!response.headers.get('content-type')?.includes('application/json')) {
        throw new Error('Feedback service is unavailable. Restart the app server and try again.');
      }
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.message || 'Could not load feedback.');
      }
      setChatFeedback(result.feedback);
    } catch (error) {
      setFeedbackError(error instanceof Error ? error.message : 'Could not load feedback.');
    } finally {
      setFeedbackLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!hasLoadedFeedback.current || activeTab === 'feedback') {
      hasLoadedFeedback.current = true;
      void loadChatFeedback();
    }
  }, [activeTab, loadChatFeedback]);

  const loadDeletedPolicies = useCallback(async () => {
    setRecycleLoading(true);
    setRecycleError('');
    try {
      const response = await fetch('/api/admin/deleted-policies');
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not load the Recycle Bin.');
      setDeletedPolicyEntries(Array.isArray(result.deletedPolicies) ? result.deletedPolicies : []);
    } catch (error) {
      setRecycleError(error instanceof Error ? error.message : 'Could not load the Recycle Bin.');
    } finally {
      setRecycleLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'recycle') void loadDeletedPolicies();
  }, [activeTab, loadDeletedPolicies]);

  // Wrapped update: pushes current policies to history before updating
  const handleUpdatePoliciesWithHistory = useCallback((updated: PolicyCategory[]) => {
    setPolicyHistory(prev => {
      const newHistory = [...prev, policies];
      return newHistory.length > MAX_HISTORY ? newHistory.slice(newHistory.length - MAX_HISTORY) : newHistory;
    });
    onUpdatePolicies(updated);
  }, [policies, onUpdatePolicies]);

  // Undo last change
  const handleUndo = () => {
    if (policyHistory.length === 0) return;
    const previousPolicies = policyHistory[policyHistory.length - 1];
    setPolicyHistory(prev => prev.slice(0, prev.length - 1));
    onUpdatePolicies(previousPolicies);
    setUndoNotice(true);
    setTimeout(() => setUndoNotice(false), 2000);
  };

  // Filter policies for current tab and hydrate hierarchical subtopics/provisions
  const tabPolicies = useMemo(() => {
    return policies
      .filter(p => p.policyType === activeTab)
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map(hydrateCategoryStructure);
  }, [policies, activeTab]);

  const toggleSelectedPolicy = (id: string) => {
    setSelectedPolicyIds(previous => previous.includes(id)
      ? previous.filter(selectedId => selectedId !== id)
      : [...previous, id]);
  };

  const selectAllPolicies = (checked: boolean) => {
    setSelectedPolicyIds(checked ? tabPolicies.map(policy => policy.id) : []);
  };

  const handleDeletePolicies = async (ids: string[]) => {
    if (ids.length === 0) return;
    const policyNames = tabPolicies.filter(policy => ids.includes(policy.id)).map(policy => policy.title);
    const confirmation = ids.length === 1
      ? `Move "${policyNames[0]}" to the Recycle Bin?`
      : `Move ${ids.length} selected policies to the Recycle Bin?`;
    if (!window.confirm(confirmation)) return;

    try {
      const response = await fetch('/api/admin/policies/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not delete the selected policies.');
      onUpdatePolicies(result.policies);
      setDeletedPolicyEntries(result.deletedPolicies);
      setSelectedPolicyIds([]);
      setSelectedCategoryId(result.policies.find((policy: PolicyCategory) => policy.policyType === activeTab)?.id || '');
      showSaveSuccess();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not delete the selected policies.');
    }
  };

  const handleRestorePolicies = async (ids: string[]) => {
    if (ids.length === 0) return;
    try {
      const response = await fetch('/api/admin/deleted-policies/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not restore the selected policies.');
      onUpdatePolicies(result.policies);
      setDeletedPolicyEntries(result.deletedPolicies);
      setSelectedDeletedIds([]);
      showSaveSuccess();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not restore the selected policies.');
    }
  };

  const handlePermanentlyDeletePolicies = async (ids: string[]) => {
    if (ids.length === 0) return;
    const confirmation = ids.length === 1
      ? 'Permanently delete this policy? This cannot be undone.'
      : `Permanently delete ${ids.length} selected policies? This cannot be undone.`;
    if (!window.confirm(confirmation)) return;
    try {
      const response = await fetch('/api/admin/deleted-policies/permanent-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not permanently delete the selected policies.');
      setDeletedPolicyEntries(result.deletedPolicies);
      setSelectedDeletedIds([]);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not permanently delete the selected policies.');
    }
  };

  const handleEmptyRecycleBin = async () => {
    if (deletedPolicyEntries.length === 0 || !window.confirm(`Permanently delete all ${deletedPolicyEntries.length} policies in the Recycle Bin? This cannot be undone.`)) return;
    try {
      const response = await fetch('/api/admin/deleted-policies/empty', { method: 'POST' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not empty the Recycle Bin.');
      setDeletedPolicyEntries([]);
      setSelectedDeletedIds([]);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not empty the Recycle Bin.');
    }
  };

  // Active category
  const activeCategory = useMemo(() => {
    if (tabPolicies.length === 0) return null;
    const found = tabPolicies.find(p => p.id === selectedCategoryId);
    return found || tabPolicies[0];
  }, [tabPolicies, selectedCategoryId]);

  // Set edit form values when activeCategory changes
  React.useEffect(() => {
    if (activeCategory) {
      setEditTitle(activeCategory.title);
      setEditPage(activeCategory.sourcePageNumber ?? activeCategory.pageNumber);
      setEditSummary(activeCategory.summary);
      setEditContent(activeCategory.content);
      setEditKeywords(activeCategory.keywords.join(', '));
      setIsEditing(false);
    }
  }, [activeCategory]);

  // Search matches across current policy book (modules, subtopics, provisions)
  const searchMatches = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase().trim();
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const results: {
      category: PolicyCategory;
      snippet: string;
      count: number;
      subtopicId?: string;
      provisionId?: string;
      provisionTitle?: string;
    }[] = [];

    for (const cat of tabPolicies) {
      let matchedProvision: { subId: string; provId: string; title: string; text: string } | null = null;
      for (const sub of cat.subtopics || []) {
        for (const prov of sub.provisions || []) {
          const provBlob = `${prov.title} ${prov.content} ${prov.conditions.join(' ')} ${prov.eligibilityRequirements.join(' ')} ${prov.exceptions.join(' ')} ${prov.keywords.join(' ')}`.toLowerCase();
          if (provBlob.includes(q)) {
            matchedProvision = { subId: sub.id, provId: prov.id, title: prov.title, text: provBlob };
            break;
          }
        }
        if (matchedProvision) break;
      }

      const full = `${cat.title} ${cat.summary} ${cat.content} ${cat.documentName || ''}`.toLowerCase();
      const occurrences = (full.match(new RegExp(escaped, 'g')) || []).length;
      if (occurrences > 0 || matchedProvision) {
        const sourceText = matchedProvision ? matchedProvision.text : full;
        const idx = sourceText.indexOf(q);
        const start = Math.max(0, idx - 40);
        const end = Math.min(sourceText.length, Math.max(0, idx) + q.length + 60);
        const rawSnippet = sourceText.slice(start, end);
        results.push({
          category: cat,
          snippet: `...${rawSnippet}...`,
          count: Math.max(1, occurrences),
          subtopicId: matchedProvision?.subId,
          provisionId: matchedProvision?.provId,
          provisionTitle: matchedProvision?.title
        });
      }
    }

    return results;
  }, [tabPolicies, searchQuery]);

  const startEditProvision = (moduleId: string, subtopicId: string, prov: PolicyProvision) => {
    setEditingProv({ moduleId, subtopicId, provId: prov.id });
    setProvForm({
      title: prov.title,
      sourcePageNumber: prov.sourcePageNumber,
      content: prov.content,
      eligibility: prov.eligibilityRequirements.join('\n'),
      conditions: prov.conditions.join('\n'),
      exceptions: prov.exceptions.join('\n'),
      keywords: prov.keywords.join(', ')
    });
  };

  const handleSaveProvision = async () => {
    if (!editingProv) return;
    try {
      const response = await fetch('/api/admin/provisions/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moduleId: editingProv.moduleId,
          subtopicId: editingProv.subtopicId,
          provisionId: editingProv.provId,
          updates: {
            title: provForm.title.trim(),
            sourcePageNumber: Number(provForm.sourcePageNumber) || 1,
            content: provForm.content.trim(),
            eligibilityRequirements: provForm.eligibility.split('\n').map(s => s.trim()).filter(Boolean),
            conditions: provForm.conditions.split('\n').map(s => s.trim()).filter(Boolean),
            exceptions: provForm.exceptions.split('\n').map(s => s.trim()).filter(Boolean),
            keywords: provForm.keywords.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
          }
        })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not update provision.');
      onUpdatePolicies(result.policies);
      setEditingProv(null);
      showSaveSuccess();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not update provision.');
    }
  };

  const handleDeleteProvision = async (moduleId: string, subtopicId: string, prov: PolicyProvision) => {
    if (!window.confirm(`Move provision "${prov.title}" to the Recycle Bin?`)) return;
    try {
      const response = await fetch('/api/admin/provisions/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moduleId, subtopicId, provisionId: prov.id })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not delete provision.');
      onUpdatePolicies(result.policies);
      if (Array.isArray(result.deletedPolicies)) setDeletedPolicyEntries(result.deletedPolicies);
      showSaveSuccess();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not delete provision.');
    }
  };

  const handleOpenOriginalSource = async (
    documentId: string | undefined,
    documentName: string,
    pageNumber: number,
    fallbackText: string
  ) => {
    if (!documentId) {
      setSourceModal({ documentName, pageNumber, text: fallbackText, loading: false });
      return;
    }
    setSourceModal({ documentName, pageNumber, text: '', loading: true });
    try {
      const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}?role=admin`);
      if (!response.ok) throw new Error('Source document unavailable.');
      const result: { document?: PolicyDocumentRecord } = await response.json();
      const pageMatch = result.document?.pages.find(p => p.pageNumber === pageNumber);
      setSourceModal({
        documentName: result.document?.fileName || documentName,
        pageNumber,
        text: pageMatch?.text || fallbackText,
        loading: false
      });
    } catch {
      setSourceModal({ documentName, pageNumber, text: fallbackText, loading: false });
    }
  };

  // Save edited category
  const handleSaveCategory = () => {
    if (!activeCategory) return;
    const updated = policies.map(p => {
      if (p.id === activeCategory.id) {
        return {
          ...p,
          title: editTitle.trim(),
          sourcePageNumber: Number(editPage) || 1,
          summary: editSummary.trim(),
          content: editContent,
          keywords: editKeywords.split(',').map(s => s.trim()).filter(Boolean),
          lastUpdated: new Date().toISOString().slice(0, 10)
        };
      }
      return p;
    });

    handleUpdatePoliciesWithHistory(updated);
    setIsEditing(false);
    showSaveSuccess();
  };

  // Add category
  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newContent.trim()) return;

    const newCat: PolicyCategory = {
      id: `${activeTab}-${Date.now()}`,
      title: newTitle.trim(),
      policyType: activeTab as PolicyRole,
      pageNumber: tabPolicies.length + 1,
      sourcePageNumber: Number(newPage) || 1,
      summary: newSummary.trim() || newTitle.trim(),
      content: newContent,
      keywords: newKeywords.split(',').map(s => s.trim()).filter(Boolean),
      lastUpdated: new Date().toISOString().slice(0, 10)
    };

    handleUpdatePoliciesWithHistory([...policies, newCat]);
    setSelectedCategoryId(newCat.id);
    setIsAddModalOpen(false);
    setNewTitle('');
    setNewSummary('');
    setNewContent('');
    setNewKeywords('');
    showSaveSuccess();
  };

  // Delete category
  const handleDeleteCategory = (catId: string) => {
    void handleDeletePolicies([catId]);
  };

  // Save branding
  const handleSaveBranding = () => {
    onUpdateLogoConfig(tempLogo);
    showSaveSuccess();
  };

  const showSaveSuccess = () => {
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2500);
  };

  // Reset policies to original Insighte defaults
  const handleResetDefaults = () => {
    if (window.confirm('Reset all policies to standard Insighte official handbook defaults? Any custom edits will be replaced.')) {
      const defaults = [...INITIAL_CONSULTANT_POLICIES, ...INITIAL_EMPLOYEE_POLICIES];
      handleUpdatePoliciesWithHistory(defaults);
      showSaveSuccess();
    }
  };

  // Export JSON backup
  const handleExportBackup = () => {
    const dataStr = JSON.stringify({ policies, logoConfig, exportedAt: new Date().toISOString() }, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `insighte-policies-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // Import JSON backup
  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        if (Array.isArray(json.policies)) {
          handleUpdatePoliciesWithHistory(json.policies);
          if (json.logoConfig) onUpdateLogoConfig(json.logoConfig);
          showSaveSuccess();
          alert('Policies and branding imported successfully!');
        } else {
          alert('Invalid backup file format: missing policies array.');
        }
      } catch (err: any) {
        alert(`Error parsing JSON file: ${err.message}`);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="h-full min-h-0 w-full overflow-y-auto p-2 sm:p-6 space-y-6">
      
      {/* Top Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-6 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="flex items-center space-x-3">
          <div className="w-12 h-12 rounded-2xl bg-linear-to-br from-pink-500 to-rose-600 text-white flex items-center justify-center shadow-md shadow-pink-500/20">
            <Shield className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                Insighte Policy Administration
              </h2>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                Verified Admin
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Modular categorization, original document page navigation, keyword search & branding customization
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2">
          {savedNotice && !undoNotice && (
            <span className="flex items-center space-x-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 animate-in fade-in">
              <Check className="w-4 h-4" />
              <span>Saved Successfully</span>
            </span>
          )}

          {undoNotice && (
            <span className="flex items-center space-x-1 text-xs font-semibold text-amber-700 dark:text-amber-300 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 animate-in fade-in">
              <Check className="w-4 h-4" />
              <span>Change reverted</span>
            </span>
          )}

          {policyHistory.length > 0 && (
            <button
              onClick={handleUndo}
              className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 border border-amber-200 dark:border-amber-800 transition-colors"
              title="Undo the most recent policy change"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span>Undo last change</span>
            </button>
          )}

          <button
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
          >
            Back to Bot
          </button>

          <button
            onClick={onLogout}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-rose-200 dark:border-rose-800 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        <button
          onClick={() => {
            setSelectedPolicyIds([]);
            setActiveTab('consultant');
          }}
          className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'consultant'
              ? 'bg-pink-600 text-white shadow-md shadow-pink-500/20'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Briefcase className="w-4 h-4" />
          <span>Consultant Policy Book</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white/20">
            {policies.filter(p => p.policyType === 'consultant').length} Sections
          </span>
        </button>

        <button
          onClick={() => {
            setSelectedPolicyIds([]);
            setActiveTab('employee');
          }}
          className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'employee'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <UserCheck className="w-4 h-4" />
          <span>Employee Policy Book</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white/20">
            {policies.filter(p => p.policyType === 'employee').length} Sections
          </span>
        </button>

        <button
          onClick={() => setActiveTab('branding')}
          className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'branding'
              ? 'bg-purple-600 text-white shadow-md shadow-purple-500/20'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Palette className="w-4 h-4" />
          <span>Logo & Branding Customizer</span>
        </button>

        <button
          onClick={() => setActiveTab('backup')}
          className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'backup'
              ? 'bg-slate-800 text-white dark:bg-slate-700 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <FileUp className="w-4 h-4" />
          <span>Import / Export & Reset</span>
        </button>

        <button
          onClick={() => setActiveTab('feedback')}
          className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'feedback'
              ? 'bg-emerald-600 text-white shadow-md shadow-emerald-500/20'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <MessageSquareText className="w-4 h-4" />
          <span>Chat Feedback ({chatFeedback.length})</span>
        </button>

        <button
          onClick={() => {
            setSelectedDeletedIds([]);
            setActiveTab('recycle');
          }}
          className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'recycle'
              ? 'bg-amber-600 text-white shadow-md shadow-amber-500/20'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Archive className="w-4 h-4" />
          <span>Recycle Bin</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white/20">{deletedPolicyEntries.length}</span>
        </button>

        <button
          id="admin-upload-tab-btn"
          onClick={() => setActiveTab('upload')}
          className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'upload'
              ? 'bg-pink-600 text-white shadow-md shadow-pink-500/20'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Upload className="w-4 h-4" />
          <span>Upload Policy Document</span>
        </button>
      </div>

      {/* Main Tab Content */}
      {(activeTab === 'consultant' || activeTab === 'employee') && (
        <div className="space-y-6">
          
          {/* Keyword Search across entire Original Document */}
          <div className="p-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`Search any keyword across entire ${activeTab} policy handbook (e.g. leave, meltdown, 28th, POSH, notice)...`}
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-xs focus:outline-hidden focus:ring-2 focus:ring-pink-500/50"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => selectAllPolicies(selectedPolicyIds.length !== tabPolicies.length)}
                  disabled={tabPolicies.length === 0}
                  className="flex items-center justify-center px-3 py-2.5 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 disabled:opacity-50"
                >
                  {selectedPolicyIds.length === tabPolicies.length && tabPolicies.length > 0 ? 'Deselect All' : 'Select All'}
                </button>
                <button
                  onClick={() => void handleDeletePolicies(selectedPolicyIds)}
                  disabled={selectedPolicyIds.length === 0}
                  className="flex items-center justify-center space-x-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Selected ({selectedPolicyIds.length})</span>
                </button>
                <button
                  onClick={() => setIsAddModalOpen(true)}
                  className="flex items-center justify-center space-x-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold bg-linear-to-r from-pink-500 to-rose-600 text-white shadow-xs hover:opacity-95 transition-all shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Category / Page</span>
                </button>
              </div>
            </div>

            {/* Live Search Results */}
            {searchQuery.trim() && (
              <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2 flex items-center justify-between">
                  <span>Search matches for "{searchQuery}": {searchMatches.length} section(s) found</span>
                  <span className="text-[11px] text-pink-600 dark:text-pink-400">Click to jump to that page</span>
                </div>
                {searchMatches.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">No matches found in the {activeTab} policy handbook.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                    {searchMatches.map((m, idx) => (
                      <div
                        key={idx}
                        onClick={() => {
                          setSelectedCategoryId(m.category.id);
                          if (m.subtopicId) {
                            setFocusedSubtopicId(m.subtopicId);
                            setCollapsedSubtopics(prev => ({ ...prev, [m.subtopicId!]: false }));
                          }
                          setFocusedProvisionId(m.provisionId || null);
                          setDetailViewMode('modular');
                          setSearchQuery('');
                        }}
                        className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 hover:bg-pink-50 dark:hover:bg-pink-950/40 border border-slate-200 dark:border-slate-700/80 cursor-pointer transition-all"
                      >
                        <div className="flex items-center justify-between text-xs font-bold text-slate-900 dark:text-white">
                          <span className="truncate">
                            P.{m.category.pageNumber} · Original page {m.category.sourcePageNumber ?? m.category.pageNumber}: {m.provisionTitle || m.category.title}
                          </span>
                          <span className="px-1.5 py-0.2 rounded-sm bg-pink-100 dark:bg-pink-950 text-pink-700 dark:text-pink-300 text-[10px] shrink-0 ml-1">
                            {m.count} hits
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-1">
                          {m.snippet}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Policy Split Layout: Left Modular Categorisation & Right Original Page View / Editor */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            
            {/* Left: Modular Categorisation */}
            <div className="lg:col-span-4 space-y-3">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  Modular Categorisation ({tabPolicies.length})
                </span>
                <span className="text-[11px] text-slate-400">
                  {tabPolicies.length === 0 ? 'Add a policy to get started' : 'Click to view original page'}
                </span>
              </div>

              <div className="space-y-2">
                {tabPolicies.length === 0 && (
                  <div className="p-8 text-center rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700">
                    <BookOpen className="w-7 h-7 mx-auto mb-2 text-slate-300 dark:text-slate-600" />
                    <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">This policy book is empty</p>
                    <p className="text-[11px] text-slate-500 mt-1">Use “Add Category / Page” or upload a policy document.</p>
                  </div>
                )}
                {tabPolicies.map((cat) => {
                  const isSelected = activeCategory?.id === cat.id;
                  const subtopics = cat.subtopics || [];
                  const isExpandedInSidebar = Boolean(expandedSidebarModules[cat.id] ?? isSelected);
                  const provCount = subtopics.reduce((acc, s) => acc + s.provisions.length, 0);
                  return (
                    <div
                      key={cat.id}
                      className={`group rounded-2xl border transition-all ${
                        isSelected
                          ? 'bg-white dark:bg-slate-800 border-pink-500 dark:border-pink-500 shadow-md shadow-pink-500/10'
                          : 'bg-white/80 dark:bg-slate-900/80 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div
                        onClick={() => {
                          setSelectedCategoryId(cat.id);
                          setFocusedSubtopicId(null);
                          setFocusedProvisionId(null);
                        }}
                        className="p-3.5 cursor-pointer flex items-start justify-between"
                      >
                        <div className="flex items-start space-x-2.5 min-w-0">
                          <input
                            type="checkbox"
                            aria-label={`Select ${cat.title}`}
                            checked={selectedPolicyIds.includes(cat.id)}
                            onClick={event => event.stopPropagation()}
                            onChange={() => toggleSelectedPolicy(cat.id)}
                            className="mt-2 accent-pink-600 shrink-0"
                          />
                          <div className={`w-8 h-8 rounded-xl flex items-center justify-center text-xs font-bold shrink-0 ${
                            isSelected
                              ? 'bg-pink-600 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                          }`}>
                            P.{cat.pageNumber}
                          </div>
                          <div className="min-w-0">
                            <h4 className={`text-xs font-bold ${
                              isSelected ? 'text-pink-600 dark:text-pink-400' : 'text-slate-900 dark:text-white'
                            }`}>
                              {cat.title}
                            </h4>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1 mt-0.5">
                              {cat.summary}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10px] text-slate-400">
                              <span>{subtopics.length} subtopics · {provCount} rules</span>
                              {cat.documentName && (
                                <span className="truncate max-w-[140px] px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-900 text-slate-500 dark:text-slate-400">
                                  {cat.documentName}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0 ml-1">
                          {subtopics.length > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedSidebarModules(prev => ({ ...prev, [cat.id]: !isExpandedInSidebar }));
                              }}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                              title={isExpandedInSidebar ? 'Collapse subtopics' : 'Expand subtopics'}
                            >
                              {isExpandedInSidebar ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            </button>
                          )}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteCategory(cat.id);
                            }}
                            className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-all"
                            title="Remove category"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Nested Subtopics Hierarchy in Sidebar */}
                      {isExpandedInSidebar && subtopics.length > 0 && (
                        <div className="px-3.5 pb-3 pt-1 border-t border-slate-100 dark:border-slate-800/80 space-y-1">
                          {subtopics.map((sub, sIdx) => (
                            <button
                              key={sub.id}
                              type="button"
                              onClick={() => {
                                setSelectedCategoryId(cat.id);
                                setFocusedSubtopicId(sub.id);
                                setFocusedProvisionId(null);
                                setCollapsedSubtopics(prev => ({ ...prev, [sub.id]: false }));
                                setDetailViewMode('modular');
                              }}
                              className={`w-full text-left flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11px] transition-colors ${
                                isSelected && focusedSubtopicId === sub.id
                                  ? 'bg-pink-50 dark:bg-pink-950/40 text-pink-700 dark:text-pink-300 font-semibold'
                                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              <span className="truncate">
                                <span className="font-mono text-[10px] text-pink-500 mr-1.5">
                                  {sub.code || `${cat.pageNumber}.${sIdx + 1}`}
                                </span>
                                {sub.title}
                              </span>
                              <span className="text-[10px] text-slate-400 shrink-0">
                                {sub.provisions.length}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

            </div>

            {/* Right: Original Document Page View & Inline Editor */}
            <div className="lg:col-span-8">
              {activeCategory ? (
                <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
                  
                  {/* Page View Header */}
                  <div className="p-4 sm:p-5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center space-x-3">
                      <div className="px-3 py-1.5 rounded-xl bg-pink-100 dark:bg-pink-950/80 text-pink-700 dark:text-pink-300 font-bold text-xs border border-pink-200 dark:border-pink-800">
                        P.{activeCategory.pageNumber} · Original page {activeCategory.sourcePageNumber ?? activeCategory.pageNumber}
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                          {isEditing ? editTitle : activeCategory.title}
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {activeCategory.documentName ? `${activeCategory.documentName} · ` : ''}Last Updated: {activeCategory.lastUpdated}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!isEditing && (
                        <div className="flex items-center bg-slate-200/70 dark:bg-slate-900 p-0.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setDetailViewMode('modular')}
                            className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                              detailViewMode === 'modular'
                                ? 'bg-white dark:bg-slate-700 text-pink-600 dark:text-pink-300 shadow-2xs'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            Modular Rules
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailViewMode('raw')}
                            className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                              detailViewMode === 'raw'
                                ? 'bg-white dark:bg-slate-700 text-pink-600 dark:text-pink-300 shadow-2xs'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            Full Document Text
                          </button>
                        </div>
                      )}
                      {isEditing ? (
                        <>
                          <button
                            onClick={() => setIsEditing(false)}
                            className="px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                          >
                            Cancel
                          </button>
                          <button
                            onClick={handleSaveCategory}
                            className="flex items-center space-x-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-colors"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>Save Updates</span>
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => setIsEditing(true)}
                          className="flex items-center space-x-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-pink-600 hover:bg-pink-700 text-white shadow-xs transition-colors"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit This Page</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Page Content / Editor Area */}
                  <div className="p-5 sm:p-6 space-y-4">
                    {isEditing ? (
                      <div className="space-y-4 text-xs">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1">
                              Section Title
                            </label>
                            <input
                              type="text"
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1">
                              Original PDF Page Number
                            </label>
                            <input
                              type="number"
                              value={editPage}
                              onChange={(e) => setEditPage(Number(e.target.value))}
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1">
                            Executive Summary (Shown in bot citations)
                          </label>
                          <input
                            type="text"
                            value={editSummary}
                            onChange={(e) => setEditSummary(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                          />
                        </div>

                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1">
                            Original Document Page Full Content
                          </label>
                          <textarea
                            rows={14}
                            value={editContent}
                            onChange={(e) => setEditContent(e.target.value)}
                            className="w-full px-3.5 py-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-mono leading-relaxed"
                          />
                        </div>

                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1">
                            Keywords for Policy Search (comma-separated)
                          </label>
                          <input
                            type="text"
                            value={editKeywords}
                            onChange={(e) => setEditKeywords(e.target.value)}
                            placeholder="e.g. leave, 48 hours, emergency, substitute, absence"
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {/* Summary Box */}
                        <div className="p-3.5 rounded-2xl bg-pink-50/60 dark:bg-pink-950/20 border border-pink-100 dark:border-pink-900/30">
                          <span className="text-[10px] font-bold text-pink-700 dark:text-pink-300 uppercase tracking-wider block mb-1">
                            Module Summary
                          </span>
                          <p className="text-xs text-pink-900 dark:text-pink-200 leading-relaxed italic">
                            {activeCategory.summary}
                          </p>
                        </div>

                        {detailViewMode === 'modular' && (activeCategory.subtopics?.length || 0) > 0 ? (
                          <div className="space-y-3">
                            {activeCategory.subtopics!.map((sub, sIdx) => {
                              const isCollapsed = Boolean(collapsedSubtopics[sub.id]);
                              const isSubFocused = focusedSubtopicId === sub.id;
                              return (
                                <div
                                  key={sub.id}
                                  className={`rounded-2xl border overflow-hidden ${
                                    isSubFocused
                                      ? 'border-pink-400 dark:border-pink-600'
                                      : 'border-slate-200 dark:border-slate-800'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => setCollapsedSubtopics(prev => ({ ...prev, [sub.id]: !isCollapsed }))}
                                    className="w-full flex items-center justify-between px-4 py-3 bg-slate-50 dark:bg-slate-800/60 text-left"
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      <Layers className="w-3.5 h-3.5 text-pink-500 shrink-0" />
                                      <span className="text-xs font-mono font-bold text-pink-600 dark:text-pink-400">
                                        {sub.code || `${activeCategory.pageNumber}.${sIdx + 1}`}
                                      </span>
                                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                        {sub.title}
                                      </span>
                                      <span className="text-[11px] text-slate-400 shrink-0">
                                        ({sub.provisions.length} {sub.provisions.length === 1 ? 'provision' : 'provisions'})
                                      </span>
                                    </div>
                                    {isCollapsed ? <ChevronRight className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                                  </button>

                                  {!isCollapsed && (
                                    <div className="p-3.5 space-y-3 bg-white dark:bg-slate-900">
                                      {sub.provisions.map(prov => {
                                        const isEditingThis =
                                          editingProv?.moduleId === activeCategory.id &&
                                          editingProv.subtopicId === sub.id &&
                                          editingProv.provId === prov.id;
                                        const isProvFocused = focusedProvisionId === prov.id;
                                        return (
                                          <div
                                            key={prov.id}
                                            className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                                              isProvFocused
                                                ? 'border-pink-400 bg-pink-50/30 dark:bg-pink-950/20'
                                                : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30'
                                            }`}
                                          >
                                            <div className="flex flex-wrap items-start justify-between gap-2">
                                              <div>
                                                <div className="flex flex-wrap items-center gap-2">
                                                  <h5 className="text-xs font-bold text-slate-900 dark:text-white">
                                                    {prov.title}
                                                  </h5>
                                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                                    v{prov.version || 1}
                                                  </span>
                                                  <button
                                                    type="button"
                                                    onClick={() => void handleOpenOriginalSource(prov.documentId, prov.documentName, prov.sourcePageNumber, prov.content)}
                                                    className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-pink-100 dark:bg-pink-950/60 text-pink-700 dark:text-pink-300 hover:underline"
                                                  >
                                                    Original Page {prov.sourcePageNumber}
                                                  </button>
                                                </div>
                                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                                  Source: {prov.documentName} · Updated {prov.lastUpdated}
                                                </p>
                                              </div>

                                              <div className="flex items-center gap-1">
                                                <button
                                                  type="button"
                                                  onClick={() => void handleOpenOriginalSource(prov.documentId, prov.documentName, prov.sourcePageNumber, prov.content)}
                                                  className="p-1.5 rounded-lg text-slate-400 hover:text-pink-600 hover:bg-pink-50 dark:hover:bg-pink-950/40"
                                                  title="View original document page"
                                                >
                                                  <FileSearch className="w-3.5 h-3.5" />
                                                </button>
                                                {(prov.versionHistory?.length || 0) > 0 && (
                                                  <button
                                                    type="button"
                                                    onClick={() => setHistoryModalProv(prov)}
                                                    className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                                                    title="View version history"
                                                  >
                                                    <History className="w-3.5 h-3.5" />
                                                  </button>
                                                )}
                                                {isEditingThis ? (
                                                  <>
                                                    <button
                                                      type="button"
                                                      onClick={() => void handleSaveProvision()}
                                                      className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold"
                                                    >
                                                      Save
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => setEditingProv(null)}
                                                      className="px-2 py-1 rounded-lg text-[11px] text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
                                                    >
                                                      Cancel
                                                    </button>
                                                  </>
                                                ) : (
                                                  <button
                                                    type="button"
                                                    onClick={() => startEditProvision(activeCategory.id, sub.id, prov)}
                                                    className="p-1.5 rounded-lg text-slate-400 hover:text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/40"
                                                    title="Edit provision"
                                                  >
                                                    <Edit3 className="w-3.5 h-3.5" />
                                                  </button>
                                                )}
                                                <button
                                                  type="button"
                                                  onClick={() => void handleDeleteProvision(activeCategory.id, sub.id, prov)}
                                                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                                  title="Move provision to Recycle Bin"
                                                >
                                                  <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                              </div>
                                            </div>

                                            {isEditingThis ? (
                                              <div className="space-y-2.5 text-xs pt-1">
                                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                                  <input
                                                    value={provForm.title}
                                                    onChange={e => setProvForm(f => ({ ...f, title: e.target.value }))}
                                                    placeholder="Provision title"
                                                    className="sm:col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                                  />
                                                  <input
                                                    type="number"
                                                    min={1}
                                                    value={provForm.sourcePageNumber}
                                                    onChange={e => setProvForm(f => ({ ...f, sourcePageNumber: Number(e.target.value) }))}
                                                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                                  />
                                                </div>
                                                <textarea
                                                  rows={4}
                                                  value={provForm.content}
                                                  onChange={e => setProvForm(f => ({ ...f, content: e.target.value }))}
                                                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                                                />
                                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                                  <textarea
                                                    rows={2}
                                                    placeholder="Eligibility (1 per line)"
                                                    value={provForm.eligibility}
                                                    onChange={e => setProvForm(f => ({ ...f, eligibility: e.target.value }))}
                                                    className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                                  />
                                                  <textarea
                                                    rows={2}
                                                    placeholder="Conditions (1 per line)"
                                                    value={provForm.conditions}
                                                    onChange={e => setProvForm(f => ({ ...f, conditions: e.target.value }))}
                                                    className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                                  />
                                                  <textarea
                                                    rows={2}
                                                    placeholder="Exceptions (1 per line)"
                                                    value={provForm.exceptions}
                                                    onChange={e => setProvForm(f => ({ ...f, exceptions: e.target.value }))}
                                                    className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                                  />
                                                </div>
                                                <input
                                                  value={provForm.keywords}
                                                  onChange={e => setProvForm(f => ({ ...f, keywords: e.target.value }))}
                                                  placeholder="Keywords (comma-separated)"
                                                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                                />
                                              </div>
                                            ) : (
                                              <>
                                                <div className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-line leading-relaxed">
                                                  {prov.content}
                                                </div>
                                                {prov.ambiguityFlag && (
                                                  <div className="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-300">
                                                    Flagged ambiguity: {prov.ambiguityFlag}
                                                  </div>
                                                )}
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
                        ) : (
                          /* Exact Page Document Text */
                          <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-line select-text">
                            {activeCategory.content}
                          </div>
                        )}

                        {/* Keywords Pill List */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-2">
                          <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 mr-1">
                            Index Keywords:
                          </span>
                          {activeCategory.keywords.map((kw, i) => (
                            <span
                              key={i}
                              className="px-2.5 py-0.5 rounded-lg text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700"
                            >
                              {kw}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                </div>
              ) : (
                <div className="p-12 text-center text-slate-400">
                  Select a category on the left to view the page.
                </div>
              )}
            </div>

          </div>

        </div>
      )}

      {/* Branding & Logo Customizer Tab */}
      {activeTab === 'branding' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm space-y-8">
          
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Company Logo & Branding Customizer
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Customize company name font, color (light pink default), size, and icon/picture as requested in user brief.
            </p>
          </div>

          {/* Live Preview Showcase */}
          <div className="p-6 rounded-2xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-4">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              Live Header Logo Preview
            </span>
            <div className="flex flex-wrap items-center gap-8 p-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
              
              {/* Light Mode Preview */}
              <div className="p-4 bg-white rounded-xl border border-slate-200 flex items-center space-x-3">
                <div
                  className="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-xs"
                  style={{ backgroundColor: tempLogo.textColor }}
                >
                  <Briefcase className="w-5 h-5 text-white" />
                </div>
                <div>
                  <span
                    className={`font-bold tracking-tight block ${
                      tempLogo.fontSize === 'sm' ? 'text-lg' : tempLogo.fontSize === 'md' ? 'text-xl' : tempLogo.fontSize === 'lg' ? 'text-2xl' : 'text-3xl'
                    }`}
                    style={{
                      color: tempLogo.textColor,
                      fontFamily: tempLogo.fontFamily
                    }}
                  >
                    {tempLogo.brandText}
                  </span>
                  <span className="text-[10px] text-slate-500 uppercase tracking-wider">
                    {tempLogo.subText}
                  </span>
                </div>
              </div>

              {/* Dark Mode Preview */}
              <div className="p-4 bg-slate-950 rounded-xl border border-slate-800 flex items-center space-x-3">
                <div
                  className="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-xs"
                  style={{ backgroundColor: tempLogo.textColor }}
                >
                  <Briefcase className="w-5 h-5 text-white" />
                </div>
                <div>
                  <span
                    className={`font-bold tracking-tight block ${
                      tempLogo.fontSize === 'sm' ? 'text-lg' : tempLogo.fontSize === 'md' ? 'text-xl' : tempLogo.fontSize === 'lg' ? 'text-2xl' : 'text-3xl'
                    }`}
                    style={{
                      color: tempLogo.textColor,
                      fontFamily: tempLogo.fontFamily
                    }}
                  >
                    {tempLogo.brandText}
                  </span>
                  <span className="text-[10px] text-slate-400 uppercase tracking-wider">
                    {tempLogo.subText}
                  </span>
                </div>
              </div>

            </div>
          </div>

          {/* Form Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6 text-xs">
            
            {/* Brand Text */}
            <div>
              <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1.5">
                Brand Logo Text
              </label>
              <input
                type="text"
                value={tempLogo.brandText}
                onChange={(e) => setTempLogo({ ...tempLogo, brandText: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              />
            </div>

            {/* Subtext */}
            <div>
              <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1.5">
                Subheading / Tagline
              </label>
              <input
                type="text"
                value={tempLogo.subText}
                onChange={(e) => setTempLogo({ ...tempLogo, subText: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              />
            </div>

            {/* Font Family */}
            <div>
              <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1.5">
                Font Family
              </label>
              <select
                value={tempLogo.fontFamily}
                onChange={(e) => setTempLogo({ ...tempLogo, fontFamily: e.target.value as any })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              >
                <option value="Inter">Inter (Clean Modern Sans)</option>
                <option value="Plus Jakarta Sans">Plus Jakarta Sans (Contemporary)</option>
                <option value="Outfit">Outfit (Geometric Tech)</option>
                <option value="Playfair Display">Playfair Display (Elegant Serif)</option>
                <option value="sans-serif">System Sans-Serif</option>
              </select>
            </div>

            {/* Color (Light pink default & presets) */}
            <div>
              <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1.5">
                Logo Color (Light Pink Default)
              </label>
              <div className="flex items-center space-x-2">
                <input
                  type="color"
                  value={tempLogo.textColor}
                  onChange={(e) => setTempLogo({ ...tempLogo, textColor: e.target.value })}
                  className="w-10 h-10 rounded-xl cursor-pointer border-0 bg-transparent p-0"
                />
                <input
                  type="text"
                  value={tempLogo.textColor}
                  onChange={(e) => setTempLogo({ ...tempLogo, textColor: e.target.value })}
                  className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-mono"
                />
              </div>

              {/* Color Presets */}
              <div className="flex items-center space-x-2 mt-2">
                {[
                  { name: 'Light Pink', hex: '#F472B6' },
                  { name: 'Rose', hex: '#FB7185' },
                  { name: 'Fuchsia', hex: '#E879F9' },
                  { name: 'Coral', hex: '#F87171' }
                ].map((preset) => (
                  <button
                    key={preset.hex}
                    type="button"
                    onClick={() => setTempLogo({ ...tempLogo, textColor: preset.hex })}
                    className="w-6 h-6 rounded-full border border-slate-300 dark:border-slate-700 shadow-xs hover:scale-110 transition-transform"
                    style={{ backgroundColor: preset.hex }}
                    title={preset.name}
                  />
                ))}
              </div>
            </div>

            {/* Font Size */}
            <div>
              <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1.5">
                Logo Font Size
              </label>
              <select
                value={tempLogo.fontSize}
                onChange={(e) => setTempLogo({ ...tempLogo, fontSize: e.target.value as any })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              >
                <option value="sm">Small (text-lg)</option>
                <option value="md">Medium (text-xl)</option>
                <option value="lg">Large (text-2xl - Default)</option>
                <option value="xl">Extra Large (text-3xl)</option>
              </select>
            </div>

            {/* Icon / Emblem Choice */}
            <div>
              <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1.5">
                Logo Emblem / Icon
              </label>
              <select
                value={tempLogo.iconType}
                onChange={(e) => setTempLogo({ ...tempLogo, iconType: e.target.value as any })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              >
                <option value="brain-heart">Care & Inclusion Emblem</option>
                <option value="butterfly">Neurodiversity Butterfly</option>
                <option value="star-child">Special Educator & Child</option>
              </select>
            </div>

          </div>

          <div className="flex items-center justify-end space-x-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <button
              onClick={() => setTempLogo({
                fontFamily: 'Plus Jakarta Sans',
                textColor: '#F472B6',
                fontSize: 'lg',
                fontWeight: 'font-extrabold',
                iconType: 'brain-heart',
                brandText: 'insighte',
                subText: 'Child Inclusion & Shadow Care'
              })}
              className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Reset to Pink Default
            </button>

            <button
              onClick={handleSaveBranding}
              className="flex items-center space-x-2 px-5 py-2.5 rounded-xl text-xs font-semibold bg-linear-to-r from-pink-500 to-rose-600 text-white shadow-md shadow-pink-500/20 hover:opacity-95 transition-all"
            >
              <Save className="w-4 h-4" />
              <span>Apply & Save Branding</span>
            </button>
          </div>

        </div>
      )}

      {/* Backup, Import, and Reset Tab */}
      {activeTab === 'backup' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm space-y-6">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Data Management & Policy Backup
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Upload local policy documents, export JSON configurations, or restore the standard Insighte handbook.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            {/* Export */}
            <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 space-y-3">
              <div className="w-10 h-10 rounded-xl bg-pink-100 dark:bg-pink-950/60 text-pink-600 dark:text-pink-400 flex items-center justify-center">
                <Download className="w-5 h-5" />
              </div>
              <h4 className="font-bold text-slate-900 dark:text-white">Export Policy Snapshot</h4>
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                Download a complete JSON file containing all consultant & employee policies, categories, and branding settings.
              </p>
              <button
                onClick={handleExportBackup}
                className="w-full py-2 px-3 rounded-xl font-semibold bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-600 hover:bg-slate-100 transition-colors"
              >
                Download JSON Backup
              </button>
            </div>

            {/* Import */}
            <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 space-y-3">
              <div className="w-10 h-10 rounded-xl bg-purple-100 dark:bg-purple-950/60 text-purple-600 dark:text-purple-400 flex items-center justify-center">
                <FileUp className="w-5 h-5" />
              </div>
              <h4 className="font-bold text-slate-900 dark:text-white">Import Policies File</h4>
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                Upload a JSON backup file locally to update policies, categories, and page indexes in bulk.
              </p>
              <label className="block w-full py-2 px-3 rounded-xl font-semibold text-center bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-600 hover:bg-slate-100 cursor-pointer transition-colors">
                <span>Select JSON File</span>
                <input
                  type="file"
                  accept=".json"
                  onChange={handleImportBackup}
                  className="hidden"
                />
              </label>
            </div>

            {/* Reset */}
            <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 space-y-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                <RotateCcw className="w-5 h-5" />
              </div>
              <h4 className="font-bold text-slate-900 dark:text-white">Restore Insighte Defaults</h4>
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                Reset both consultant & employee policies back to the official standard Insighte Child Inclusion Handbook.
              </p>
              <button
                onClick={handleResetDefaults}
                className="w-full py-2 px-3 rounded-xl font-semibold bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 transition-colors"
              >
                Reset to Official Defaults
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'recycle' && (
        <div className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Policy Recycle Bin</h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Restore policies to their original book or permanently remove them.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setSelectedDeletedIds(
                  selectedDeletedIds.length === deletedPolicyEntries.length
                    ? []
                    : deletedPolicyEntries.map(entry => entry.id)
                )}
                disabled={deletedPolicyEntries.length === 0}
                className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-300"
              >
                {selectedDeletedIds.length === deletedPolicyEntries.length && deletedPolicyEntries.length > 0 ? 'Deselect All' : 'Select All'}
              </button>
              <button
                onClick={() => void handleRestorePolicies(selectedDeletedIds)}
                disabled={selectedDeletedIds.length === 0}
                className="rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                Restore Selected ({selectedDeletedIds.length})
              </button>
              <button
                onClick={() => void handlePermanentlyDeletePolicies(selectedDeletedIds)}
                disabled={selectedDeletedIds.length === 0}
                className="rounded-xl bg-rose-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                Delete Selected Permanently ({selectedDeletedIds.length})
              </button>
              <button
                onClick={() => void handleEmptyRecycleBin()}
                disabled={deletedPolicyEntries.length === 0}
                className="rounded-xl border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300"
              >
                Empty Recycle Bin
              </button>
            </div>
          </div>

          {recycleError && (
            <p role="alert" className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
              {recycleError}
            </p>
          )}
          {recycleLoading ? (
            <p className="p-8 text-center text-xs text-slate-500">Loading deleted policies...</p>
          ) : deletedPolicyEntries.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center dark:border-slate-700">
              <Archive className="mx-auto mb-2 h-7 w-7 text-slate-300 dark:text-slate-600" />
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">The Recycle Bin is empty</p>
            </div>
          ) : (
            <div className="space-y-2">
              {deletedPolicyEntries.map(entry => (
                <div key={entry.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 p-3 dark:border-slate-800">
                  <label className="flex min-w-0 flex-1 items-start gap-3">
                    <input
                      type="checkbox"
                      aria-label={`Select deleted policy ${entry.policy.title}`}
                      checked={selectedDeletedIds.includes(entry.id)}
                      onChange={() => setSelectedDeletedIds(previous => previous.includes(entry.id)
                        ? previous.filter(id => id !== entry.id)
                        : [...previous, entry.id])}
                      className="mt-1 accent-amber-600"
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-bold text-slate-900 dark:text-white">{entry.policy.title}</span>
                      <span className="mt-1 block text-[11px] text-slate-500 dark:text-slate-400">
                        {entry.originalPolicyType === 'consultant' ? 'Consultant Policy Book' : 'Employee Policy Book'}
                        {' · '}Original page {entry.originalPageNumber}
                        {' · '}Deleted {new Date(entry.deletedAt).toLocaleString()}
                      </span>
                    </span>
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => void handleRestorePolicies([entry.id])}
                      className="rounded-lg bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                    >
                      Restore
                    </button>
                    <button
                      onClick={() => void handlePermanentlyDeletePolicies([entry.id])}
                      className="rounded-lg bg-rose-50 px-3 py-1.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
                    >
                      Delete Permanently
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'feedback' && (() => {
        const consultantFeedback = chatFeedback.filter(item => item.role === 'consultant');
        const employeeFeedback = chatFeedback.filter(item => item.role === 'employee');
        const adminFeedback = chatFeedback.filter(item => item.role === 'admin');
        const filteredFeedback = (
          feedbackRoleTab === 'consultant'
            ? consultantFeedback
            : feedbackRoleTab === 'employee'
            ? employeeFeedback
            : adminFeedback
        ).slice().sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

        const toggleFeedbackSelection = (id: string) => {
          setSelectedFeedbackIds(prev =>
            prev.includes(id) ? prev.filter(itemId => itemId !== id) : [...prev, id]
          );
        };

        const handleDeleteFeedback = async (ids: string[]) => {
          if (ids.length === 0) return;
          const msg = ids.length === 1
            ? 'Delete this feedback item?'
            : `Delete ${ids.length} selected feedback items?`;
          if (!window.confirm(msg)) return;
          try {
            const response = await fetch('/api/admin/feedback/delete', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids })
            });
            const rawText = await response.text();
            let result: { message?: string; feedback?: ChatFeedback[] } = {};
            try {
              result = rawText ? JSON.parse(rawText) : {};
            } catch {
              throw new Error('Feedback delete service is unavailable. Please restart the server and try again.');
            }
            if (!response.ok) throw new Error(result.message || 'Could not delete feedback.');
            setChatFeedback(Array.isArray(result.feedback) ? result.feedback : chatFeedback.filter(f => !ids.includes(f.id)));
            setSelectedFeedbackIds(prev => prev.filter(id => !ids.includes(id)));
          } catch (error) {
            alert(error instanceof Error ? error.message : 'Could not delete feedback.');
          }
        };

        const handleSendToDevelopers = async (mode: 'whatsapp' | 'email' | 'csv' | 'pdf' | 'copy') => {
          if (selectedFeedbackIds.length === 0) return;
          if ((mode === 'whatsapp' || mode === 'email') && !devName.trim()) {
            alert('Please enter the developer name.');
            return;
          }
          const selectedItems = chatFeedback.filter(item => selectedFeedbackIds.includes(item.id));
          const developerPayload = {
            name: devName.trim() || 'Developer',
            contact: devContact.trim(),
            email: devEmail.trim(),
            link: devLink.trim()
          };

          const bodyText = selectedItems
            .map((item, idx) => `${idx + 1}. [${item.role}] Q: ${item.question}\nComment: ${item.comment}`)
            .join('\n\n');

          if (mode === 'whatsapp') {
            const encoded = encodeURIComponent(`*Insighte Bot Feedback (${selectedItems.length} items)*\nFor: ${developerPayload.name}\n\n${bodyText}`.slice(0, 3000));
            const digits = developerPayload.contact.replace(/[^\d]/g, '');
            const url = digits
              ? `https://api.whatsapp.com/send?phone=${digits}&text=${encoded}`
              : `https://api.whatsapp.com/send?text=${encoded}`;
            window.open(url, '_blank');
          } else if (mode === 'email') {
            const composeUrl = new URL('https://mail.google.com/mail/');
            composeUrl.searchParams.set('view', 'cm');
            composeUrl.searchParams.set('fs', '1');
            if (developerPayload.email) {
              composeUrl.searchParams.set('to', developerPayload.email);
            }
            composeUrl.searchParams.set('su', `Insighte Bot Feedback (${selectedItems.length} items)`);
            composeUrl.searchParams.set('body', bodyText);
            window.open(composeUrl.toString(), '_blank', 'noopener,noreferrer');
          } else if (mode === 'csv') {
            const escapeCsv = (val: string) => `"${String(val ?? '').replace(/"/g, '""')}"`;
            const header = ['Developer Name', 'Developer Email', 'Developer Contact', 'Role', 'Rating', 'Question', 'Answer', 'Comment', 'Created At'];
            const rows = selectedItems.map(item => [
              escapeCsv(developerPayload.name),
              escapeCsv(developerPayload.email),
              escapeCsv(developerPayload.contact),
              escapeCsv(item.role),
              escapeCsv(item.rating ?? ''),
              escapeCsv(item.question),
              escapeCsv(item.answer),
              escapeCsv(item.comment),
              escapeCsv(item.createdAt)
            ].join(','));
            const csvContent = [header.join(','), ...rows].join('\n');
            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `developer-feedback-${new Date().toISOString().slice(0, 10)}.csv`;
            link.click();
            URL.revokeObjectURL(url);
          } else if (mode === 'pdf') {
            const esc = (s: unknown) =>
              String(s ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
            const itemsHtml = selectedItems
              .map(
                (item, idx) => `
                <div style="border:1px solid #cbd5e1;border-radius:10px;padding:14px;margin-bottom:14px;page-break-inside:avoid;">
                  <div style="font-size:11px;color:#64748b;margin-bottom:6px;">
                    <strong>#${idx + 1}</strong> · ${esc(item.role)}${item.rating ? ` · ${esc(item.rating)}` : ''} · ${esc(new Date(item.createdAt).toLocaleString())}
                  </div>
                  <div style="margin-bottom:6px;font-size:12px;"><strong>Question:</strong><br/>${esc(item.question)}</div>
                  <div style="margin-bottom:6px;font-size:12px;"><strong>Answer:</strong><br/>${esc(item.answer)}</div>
                  <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:6px;padding:8px;font-size:12px;">
                    <strong>Comment:</strong><br/>${esc(item.comment)}
                  </div>
                </div>`
              )
              .join('');
            const printWin = window.open('', '_blank', 'width=850,height=900');
            if (printWin) {
              printWin.document.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <title>Insighte Bot — Developer Feedback Report</title>
</head>
<body style="font-family:system-ui,-apple-system,sans-serif;color:#0f172a;max-width:800px;margin:24px auto;padding:0 16px;">
  <h1 style="font-size:20px;margin-bottom:4px;">Insighte Bot — Developer Feedback Report</h1>
  <p style="font-size:12px;color:#475569;margin-top:0;">
    Developer: <strong>${esc(developerPayload.name)}</strong>${developerPayload.email ? ` (${esc(developerPayload.email)})` : ''}${developerPayload.contact ? ` · ${esc(developerPayload.contact)}` : ''} · ${esc(new Date().toLocaleString())}
  </p>
  <hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;" />
  ${itemsHtml}
</body>
</html>`);
              printWin.document.close();
              printWin.focus();
              printWin.print();
            }
          } else if (mode === 'copy') {
            try {
              await navigator.clipboard?.writeText(`Insighte Bot Feedback (${selectedItems.length} items) for ${developerPayload.name}\n\n${bodyText}`);
            } catch {
              // ignore clipboard errors
            }
          }

          setSendingToDevs(true);
          setDevSendNotice('');
          try {
            const response = await fetch('/api/admin/feedback/send-to-developers', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ items: selectedItems, developer: developerPayload })
            });
            const rawText = await response.text();
            let result: { message?: string } = {};
            try {
              result = rawText ? JSON.parse(rawText) : {};
            } catch {
              throw new Error('Feedback service is unavailable. Please restart the server and try again.');
            }
            if (!response.ok) throw new Error(result.message || 'Could not send feedback to developers.');

            if (saveDevContact && devName.trim()) {
              const updatedDevs = [
                developerPayload,
                ...savedDevelopers.filter(
                  d => d.name.toLowerCase() !== developerPayload.name.toLowerCase() || d.email.toLowerCase() !== developerPayload.email.toLowerCase()
                )
              ].slice(0, 10);
              setSavedDevelopers(updatedDevs);
              localStorage.setItem('insighte_saved_developers', JSON.stringify(updatedDevs));
            }

            setDevSendNotice(`Shared ${selectedItems.length} feedback item(s) with ${developerPayload.name}.`);
            setSelectedFeedbackIds([]);
            setIsDevModalOpen(false);
            setTimeout(() => setDevSendNotice(''), 5000);
          } catch (error) {
            alert(error instanceof Error ? error.message : 'Could not send feedback to developers.');
          } finally {
            setSendingToDevs(false);
          }
        };

        return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Chatbot Feedback</h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Review comments alongside their questions and answers, then select items to delete or send to developers.
              </p>
              <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                Feedback is collected for review; it does not automatically train the model.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {filteredFeedback.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const visibleIds = filteredFeedback.map(f => f.id);
                    const allSelected = visibleIds.every(id => selectedFeedbackIds.includes(id));
                    setSelectedFeedbackIds(prev =>
                      allSelected
                        ? prev.filter(id => !visibleIds.includes(id))
                        : Array.from(new Set([...prev, ...visibleIds]))
                    );
                  }}
                  className="flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {filteredFeedback.every(f => selectedFeedbackIds.includes(f.id)) ? 'Deselect All' : 'Select All'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsDevModalOpen(true)}
                disabled={selectedFeedbackIds.length === 0 || sendingToDevs}
                className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {`Send to Developers (${selectedFeedbackIds.length})`}
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteFeedback(selectedFeedbackIds)}
                disabled={selectedFeedbackIds.length === 0}
                className="flex items-center gap-1.5 rounded-xl border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {`Delete (${selectedFeedbackIds.length})`}
              </button>
              <button
                onClick={() => {
                  const blob = new Blob([JSON.stringify(chatFeedback, null, 2)], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = `insighte-chat-feedback-${new Date().toISOString().slice(0, 10)}.json`;
                  link.click();
                  URL.revokeObjectURL(url);
                }}
                disabled={chatFeedback.length === 0}
                className="flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                Export feedback
              </button>
              <button
                onClick={() => void loadChatFeedback()}
                disabled={feedbackLoading}
                className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${feedbackLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          </div>

          {/* Role Category Tabs */}
          <div className="flex flex-wrap items-center gap-2">
            {([
              { id: 'consultant', label: `Consultant Feedback (${consultantFeedback.length})` },
              { id: 'employee', label: `Employee Feedback (${employeeFeedback.length})` },
              { id: 'admin', label: `Admin Feedback (${adminFeedback.length})` }
            ] as const).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFeedbackRoleTab(tab.id)}
                className={`rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
                  feedbackRoleTab === tab.id
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {devSendNotice && (
            <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
              {devSendNotice}
            </div>
          )}

          {feedbackError && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
              {feedbackError}
            </div>
          )}

          {feedbackLoading ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              Loading feedback...
            </div>
          ) : !feedbackError && filteredFeedback.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              No {feedbackRoleTab} feedback has been submitted yet.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredFeedback.map(item => {
                const isSelected = selectedFeedbackIds.includes(item.id);
                return (
                <article
                  key={item.id}
                  className={`space-y-3 rounded-2xl border p-4 shadow-xs transition-colors ${
                    isSelected
                      ? 'border-indigo-400 bg-indigo-50/30 dark:border-indigo-700 dark:bg-indigo-950/20'
                      : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleFeedbackSelection(item.id)}
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span className="rounded-full bg-slate-100 px-2.5 py-1 font-semibold capitalize text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {item.role} {item.rating ? `· ${item.rating === 'helpful' ? 'Helpful' : 'Not helpful'}` : ''}
                      </span>
                    </label>
                    <div className="flex items-center gap-2">
                      <time className="text-slate-400 dark:text-slate-500">{new Date(item.createdAt).toLocaleDateString()}</time>
                      <button
                        type="button"
                        onClick={() => void handleDeleteFeedback([item.id])}
                        className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                        title="Delete feedback"
                        aria-label="Delete feedback"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div>
                    <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Question</h4>
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700 dark:text-slate-300">{item.question}</p>
                  </div>
                  <div>
                    <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Answer</h4>
                    <p className="max-h-32 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-slate-600 dark:text-slate-400">{item.answer}</p>
                  </div>
                  <div className="rounded-xl border border-emerald-100 bg-emerald-50/70 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/20">
                    <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">Comment</h4>
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800 dark:text-slate-200">{item.comment}</p>
                  </div>
                </article>
                );
              })}
            </div>
          )}

          {isDevModalOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
              <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      Send Feedback to Developer ({selectedFeedbackIds.length} selected)
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Choose a saved developer or enter new developer contact details.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsDevModalOpen(false)}
                    className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Close
                  </button>
                </div>

                {savedDevelopers.length > 0 && (
                  <div className="mb-4">
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
                      Saved Developers
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {savedDevelopers.map((dev, idx) => (
                        <button
                          key={`${dev.name}-${idx}`}
                          type="button"
                          onClick={() => {
                            setDevName(dev.name);
                            setDevContact(dev.contact);
                            setDevEmail(dev.email);
                            setDevLink(dev.link);
                          }}
                          className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
                        >
                          {dev.name}{dev.email ? ` (${dev.email})` : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1">
                      Developer Name *
                    </label>
                    <input
                      type="text"
                      value={devName}
                      onChange={e => setDevName(e.target.value)}
                      placeholder="e.g. Rahul Sharma"
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1">
                        Email
                      </label>
                      <input
                        type="email"
                        value={devEmail}
                        onChange={e => setDevEmail(e.target.value)}
                        placeholder="dev@insighte.in"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1">
                        Contact / Phone / Slack
                      </label>
                      <input
                        type="text"
                        value={devContact}
                        onChange={e => setDevContact(e.target.value)}
                        placeholder="+91 98765 43210"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1">
                      Issue / Ticket / Doc Link (optional)
                    </label>
                    <input
                      type="url"
                      value={devLink}
                      onChange={e => setDevLink(e.target.value)}
                      placeholder="https://github.com/..."
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={saveDevContact}
                      onChange={e => setSaveDevContact(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Save developer details for future use</span>
                  </label>
                </div>

                <div className="mt-5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-2">
                    Export &amp; Share
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      disabled={sendingToDevs}
                      onClick={() => void handleSendToDevelopers('whatsapp')}
                      className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                    >
                      WhatsApp
                    </button>
                    <button
                      type="button"
                      disabled={sendingToDevs}
                      onClick={() => void handleSendToDevelopers('email')}
                      className="rounded-xl border border-purple-200 bg-purple-50 px-3 py-2 text-xs font-semibold text-purple-700 hover:bg-purple-100 disabled:opacity-50 dark:border-purple-800 dark:bg-purple-950/50 dark:text-purple-300"
                    >
                      Email
                    </button>
                    <button
                      type="button"
                      disabled={sendingToDevs}
                      onClick={() => void handleSendToDevelopers('csv')}
                      className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                    >
                      Export CSV
                    </button>
                    <button
                      type="button"
                      disabled={sendingToDevs}
                      onClick={() => void handleSendToDevelopers('pdf')}
                      className="rounded-xl border border-orange-200 bg-orange-50 px-3 py-2 text-xs font-semibold text-orange-700 hover:bg-orange-100 disabled:opacity-50 dark:border-orange-800 dark:bg-orange-950/50 dark:text-orange-300"
                    >
                      Export PDF
                    </button>
                    <button
                      type="button"
                      disabled={sendingToDevs}
                      onClick={() => void handleSendToDevelopers('copy')}
                      className="col-span-2 sm:col-span-2 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      Copy Transcript
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        );
      })()}

      {activeTab === 'upload' && (
        <PolicyUploader
          existingPolicies={policies}
          onUpdatePolicies={onUpdatePolicies}
        />
      )}

      {/* Add Category Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in">
          <div className="w-full max-w-xl bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="p-5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Add New Policy Category & Document Page ({activeTab.toUpperCase()})
              </h3>
              <button
                onClick={() => setIsAddModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-xs"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAddCategory} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                    Category Title *
                  </label>
                  <input
                    type="text"
                    required
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="e.g. Health & Safety / POSH Guidelines"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                    Original PDF Page Number *
                  </label>
                  <input
                    type="number"
                    required
                    value={newPage}
                    onChange={(e) => setNewPage(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                  Executive Summary
                </label>
                <input
                  type="text"
                  value={newSummary}
                  onChange={(e) => setNewSummary(e.target.value)}
                  placeholder="Brief summary of policy provisions"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                  Full Page Content *
                </label>
                <textarea
                  rows={8}
                  required
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="Enter the complete text of this policy page..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                  Keywords (comma-separated for search & retrieval)
                </label>
                <input
                  type="text"
                  value={newKeywords}
                  onChange={(e) => setNewKeywords(e.target.value)}
                  placeholder="e.g. conduct, reporting, safe, student"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex items-center justify-end space-x-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl font-semibold bg-pink-600 hover:bg-pink-700 text-white shadow-xs"
                >
                  Add Category to Document
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Provision Version History Modal */}
      {historyModalProv && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-2xl max-h-[82vh] flex flex-col bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Version History — {historyModalProv.title}
                </h3>
                <p className="text-xs text-slate-500">Current: v{historyModalProv.version} (Page {historyModalProv.sourcePageNumber})</p>
              </div>
              <button onClick={() => setHistoryModalProv(null)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3 text-xs">
              <div className="p-3.5 rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20">
                <div className="font-bold text-emerald-700 dark:text-emerald-300 mb-1">
                  Current Version v{historyModalProv.version} · Updated {historyModalProv.lastUpdated} · Page {historyModalProv.sourcePageNumber}
                </div>
                <p className="whitespace-pre-wrap text-slate-800 dark:text-slate-200 font-mono">{historyModalProv.content}</p>
              </div>
              {[...(historyModalProv.versionHistory || [])].reverse().map((v, i) => (
                <div key={i} className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40">
                  <div className="font-bold text-slate-700 dark:text-slate-300 mb-1">
                    v{v.version} · {v.updatedAt} · Page {v.sourcePageNumber}
                    {v.changeNote && <span className="ml-2 font-normal text-slate-500">({v.changeNote})</span>}
                  </div>
                  <p className="whitespace-pre-wrap text-slate-600 dark:text-slate-400 font-mono">{v.content}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Original Source Page Viewer Modal */}
      {sourceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-2xl max-h-[82vh] flex flex-col bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">{sourceModal.documentName}</h3>
                <p className="text-xs text-pink-600 dark:text-pink-400">Original Page {sourceModal.pageNumber}</p>
              </div>
              <button onClick={() => setSourceModal(null)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto text-xs font-mono whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-slate-200">
              {sourceModal.loading ? 'Loading original document page...' : sourceModal.text}
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
