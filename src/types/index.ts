export type PolicyRole = 'consultant' | 'employee';
export type UserRole = 'consultant' | 'employee' | 'admin';

export interface ProvisionVersion {
  version: number;
  updatedAt: string;
  title: string;
  content: string;
  conditions: string[];
  eligibilityRequirements: string[];
  exceptions: string[];
  keywords: string[];
  sourcePageNumber: number;
  documentName?: string;
  changeNote?: string;
}

export interface PolicyProvision {
  id: string;
  documentId: string;
  policyType: PolicyRole;
  categoryName?: string;
  parentModuleId: string;
  parentModuleTitle: string;
  subtopicId: string;
  subtopicTitle: string;
  title: string;
  content: string;
  conditions: string[];
  eligibilityRequirements: string[];
  exceptions: string[];
  keywords: string[];
  documentName: string;
  sourcePageNumber: number;
  pageNumbers?: number[];
  sourceReference: string;
  lastUpdated: string;
  version: number;
  contentHash?: string;
  normalizedHash?: string;
  ambiguityFlag?: string;
  versionHistory?: ProvisionVersion[];
}

export interface PolicySubtopic {
  id: string;
  moduleId: string;
  code?: string;
  title: string;
  summary?: string;
  sourcePageNumber?: number;
  provisions: PolicyProvision[];
}

export interface PolicyCategory {
  id: string;
  title: string;
  categoryName?: string;
  policyType: PolicyRole;
  /** Position in the policy book; reassigned after additions, deletions, and restorations. */
  pageNumber: number;
  /** Page in the original uploaded document. */
  sourcePageNumber?: number;
  documentId?: string;
  documentName?: string;
  sourceReference?: string;
  lastUpdated: string;
  summary: string;
  content: string;
  keywords: string[];
  version?: number;
  contentHash?: string;
  subtopics?: PolicySubtopic[];
}

export interface DocumentPage {
  pageNumber: number;
  text: string;
}

export interface PolicyDocumentRecord {
  id: string;
  fileName: string;
  policyType: PolicyRole;
  contentHash: string;
  normalizedHash: string;
  wordCount: number;
  charCount: number;
  pageCount: number;
  pages: DocumentPage[];
  uploadedAt: string;
  lastAnalyzedAt: string;
  moduleIds: string[];
}

export type DuplicateMatchStatus = 'new' | 'exact_duplicate' | 'modified' | 'conflict';

export interface DraftProvisionItem {
  id: string;
  title: string;
  content: string;
  conditions: string[];
  eligibilityRequirements: string[];
  exceptions: string[];
  keywords: string[];
  sourcePageNumber: number;
  pageNumbers?: number[];
  sourceReference: string;
  ambiguityFlag?: string;
  confidence?: number;
  approved: boolean;
  edited: boolean;
  matchStatus: DuplicateMatchStatus;
  similarityScore?: number;
  matchedProvisionId?: string;
  matchedModuleId?: string;
  matchedSubtopicId?: string;
  previousProvision?: PolicyProvision;
  conflictReason?: string;
}

export interface DraftSubtopicItem {
  id: string;
  code?: string;
  title: string;
  summary?: string;
  sourcePageNumber: number;
  provisions: DraftProvisionItem[];
}

export interface DraftPolicyModule {
  id: string;
  title: string;
  categoryName?: string;
  policyType: PolicyRole;
  pageNumber: number;
  summary: string;
  keywords: string[];
  confidence?: number;
  matchStatus: DuplicateMatchStatus;
  matchedModuleId?: string;
  subtopics: DraftSubtopicItem[];
}

export interface DocumentDuplicateInfo {
  status: 'new' | 'exact_duplicate' | 'partial_update' | 'similar_document';
  similarityScore: number;
  matchedDocumentId?: string;
  matchedFileName?: string;
  matchedUploadedAt?: string;
  message: string;
}

export interface PolicyCitation {
  categoryId: string;
  title: string;
  pageNumber: number;
  snippet?: string;
  policyType: PolicyRole;
  documentId?: string;
  documentName?: string;
  moduleId?: string;
  moduleTitle?: string;
  subtopicId?: string;
  subtopicTitle?: string;
  provisionId?: string;
  provisionTitle?: string;
  sourceReference?: string;
  highlightText?: string;
  pageNumbers?: number[];
}

export interface SuggestedAction {
  label: string;
  action: 'switch_role' | 'verify_id' | 'ask_query' | 'view_page' | 'open_admin';
  payload?: any;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'bot' | 'system';
  role: PolicyRole | 'admin';
  text: string;
  timestamp: string;
  citations?: PolicyCitation[];
  isOutOfDomain?: boolean;
  requiresEmployeeId?: boolean;
  suggestedActions?: SuggestedAction[];
  isError?: boolean;
}

export interface LogoConfig {
  fontFamily: 'Plus Jakarta Sans' | 'Inter' | 'Outfit' | 'Playfair Display' | 'sans-serif' | 'serif' | 'monospace';
  textColor: string;
  fontSize: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  fontWeight: 'font-normal' | 'font-medium' | 'font-semibold' | 'font-bold' | 'font-extrabold';
  iconType: 'brain-heart' | 'butterfly' | 'star-child' | 'sparkles' | 'custom';
  customImageUrl?: string;
  brandText: string;
  subText: string;
}

// Draft category produced by AI analysis — awaits admin approval before being merged into live policies
export interface DraftPolicyCategory {
  id: string;
  title: string;
  policyType: PolicyRole;
  pageNumber: number;
  summary: string;
  content: string;
  keywords: string[];
  approved: boolean;
  edited: boolean;
  confidence?: number; // 0-1, optional AI-provided confidence
}

export interface SearchMatch {
  categoryId: string;
  title: string;
  pageNumber: number;
  policyType: PolicyRole;
  snippet: string;
  matchIndex: number;
}
