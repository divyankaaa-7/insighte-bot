import { PolicyCategory, PolicyCitation, PolicyProvision, PolicyRole } from '../types';
import { INSIGHTE_COMPANY_PROFILE } from '../data/defaultPolicies';
import { flattenProvisions, hydrateCategoryStructure, normalizePolicyText } from './policyHierarchy';

// Keywords that indicate the query is asking about internal full-time employee policies
const EMPLOYEE_SPECIFIC_TERMS = [
  'employee leave', 'earned leave', 'el quota', 'permanent leave', 'casual leave for employee',
  'provident fund', 'epf', 'esi', 'health insurance 5 lakh', 'annual appraisal',
  'annual increment', 'maternity leave 26 weeks', 'paternity leave 10 days',
  'full time salary', 'full time benefits', 'permanent staff', 'internal employee',
  'non-compete 12 months', '30 days notice', 'gratuity 5 years', 'hrms portal check-in'
];

// In-domain keywords related to Insighte, autism, shadow teaching, education, and company policies
const IN_DOMAIN_KEYWORDS = [
  'insighte', 'shadow', 'teacher', 'consultant', 'employee', 'policy', 'leave', 'absence',
  'sick', 'emergency', 'notice', 'autism', 'asd', 'adhd', 'special needs', 'neurodiverse',
  'meltdown', 'sensory', 'posh', 'harassment', 'sexual harassment', 'pocso', 'child',
  'classroom', 'conduct', 'dress code', 'mobile phone', 'parents', 'school', 'iep',
  'audit', 'remuneration', 'invoice', 'invoicing', 'salary', 'timesheet', '28th',
  'payment', 'payout', 'tds', 'confidentiality', 'photo', 'social media', 'video',
  'grievance', 'termination', 'resignation', 'appraisal', 'insurance', 'provident fund',
  'pediatrician', 'therapy', 'inclusion', 'student', 'id', 'credential', 'company',
  'site', 'website', 'service', 'training', 'contact', 'hours', 'support', 'ic', 'committee',
  'carry forward', 'encashment', 'eligibility', 'condition', 'exception', 'probation', 'benefit',
  'allowance', 'reimbursement', 'working', 'remote', 'safety', 'asset', 'equipment'
];

// Lightweight synonym groups for semantic-aware provision retrieval
const SEMANTIC_SYNONYM_GROUPS: string[][] = [
  ['carry forward', 'rollover', 'accumulate', 'unused leave', 'carryover', 'balance'],
  ['encashment', 'encash', 'cash out', 'monetize', 'leave payout'],
  ['leave', 'absence', 'pto', 'time off', 'vacation', 'sick', 'casual', 'earned'],
  ['eligibility', 'eligible', 'qualify', 'qualified', 'criteria', 'applicable'],
  ['limit', 'maximum', 'cap', 'ceiling', 'quota', 'days'],
  ['procedure', 'process', 'apply', 'application', 'approval', 'workflow', 'submit', 'deadline'],
  ['expiry', 'expire', 'lapse', 'forfeit', 'validity'],
  ['salary', 'pay', 'remuneration', 'compensation', 'invoice', 'payout', 'timesheet', 'tds'],
  ['harassment', 'posh', 'bullying', 'misconduct', 'complaint', 'ic', 'committee'],
  ['meltdown', 'crisis', 'sensory', 'de-escalation', 'dysregulation', 'restraint'],
  ['resign', 'resignation', 'notice', 'termination', 'separation', 'exit'],
  ['confidential', 'confidentiality', 'privacy', 'nda', 'photo', 'social media', 'record'],
  ['maternity', 'paternity', 'adoption', 'parental'],
  ['health', 'insurance', 'medical', 'epf', 'pf', 'provident fund', 'esi', 'gratuity']
];

const STOP_WORDS = new Set([
  'what', 'when', 'where', 'which', 'whom', 'whose', 'this', 'that', 'these', 'those',
  'there', 'their', 'they', 'them', 'with', 'from', 'into', 'about', 'under', 'over',
  'does', 'have', 'has', 'had', 'were', 'was', 'are', 'will', 'would', 'could', 'should',
  'can', 'may', 'might', 'for', 'and', 'the', 'how', 'many', 'much', 'any', 'all'
]);

function expandQueryTerms(queryTokens: string[], normalizedQuery: string): string[] {
  const expanded = new Set<string>(queryTokens);
  for (const group of SEMANTIC_SYNONYM_GROUPS) {
    const matchedGroup = group.some(term =>
      normalizedQuery.includes(term) || queryTokens.some(t => term.includes(t) && t.length >= 4)
    );
    if (matchedGroup) {
      for (const term of group) {
        expanded.add(term);
        term.split(/\s+/).filter(w => w.length > 2).forEach(w => expanded.add(w));
      }
    }
  }
  return Array.from(expanded);
}

// Check if query is clearly outside the scope of company policies and operations
export function checkIsOutOfDomain(query: string, categories: PolicyCategory[] = []): boolean {
  const normalized = query.toLowerCase().trim();
  if (normalized.length < 3) return false;

  const outOfDomainTriggers = [
    'capital of', 'weather in', 'write python', 'write javascript', 'code for',
    'crypto', 'bitcoin', 'ethereum', 'recipe for', 'how to bake', 'movie', 'song',
    'football', 'cricket score', 'fifa', 'who won', 'stock price', 'joke',
    'tell me a story about a dragon', 'translate into spanish', 'quantum physics',
    'solve equation', 'math problem', 'elon musk', 'donald trump', 'barack obama'
  ];

  for (const trigger of outOfDomainTriggers) {
    if (normalized.includes(trigger)) {
      return true;
    }
  }

  const hasDomainTerm = IN_DOMAIN_KEYWORDS.some(term => normalized.includes(term));
  if (hasDomainTerm) return false;

  // Check dynamically against active policy titles/keywords/provisions so uploaded policies are never rejected
  if (categories.length > 0) {
    const tokens = normalizePolicyText(normalized)
      .split(/\s+/)
      .filter(t => t.length > 3 && !STOP_WORDS.has(t));
    for (const cat of categories) {
      const catBlob = `${cat.title} ${cat.summary} ${cat.keywords.join(' ')}`.toLowerCase();
      if (tokens.some(t => catBlob.includes(t))) {
        return false;
      }
    }
  }

  const words = normalized.split(/\s+/).filter(w => w.length > 2);
  if (words.length >= 4 && !hasDomainTerm) {
    return true;
  }

  return false;
}

// Check if a consultant is asking for employee-only policies
export function checkConsultantQueryingEmployeePolicy(query: string, currentRole: PolicyRole): boolean {
  if (currentRole === 'employee') return false;

  const normalized = query.toLowerCase();
  if (
    normalized.includes('consultant') &&
    !normalized.includes('employee') &&
    !normalized.includes('permanent') &&
    !normalized.includes('full time')
  ) {
    return false;
  }
  const matchesEmployeeTerm = EMPLOYEE_SPECIFIC_TERMS.some(term => normalized.includes(term));
  if (matchesEmployeeTerm) return true;

  if (
    (normalized.includes('employee') || normalized.includes('full time') || normalized.includes('permanent')) &&
    (normalized.includes('leave') || normalized.includes('salary') || normalized.includes('appraisal') || normalized.includes('pf') || normalized.includes('insurance') || normalized.includes('notice'))
  ) {
    return true;
  }

  return false;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scoreProvision(
  prov: PolicyProvision,
  normalizedQuery: string,
  primaryTokens: string[],
  expandedTerms: string[]
): number {
  let score = 0;
  const provTitle = prov.title.toLowerCase();
  const subTitle = prov.subtopicTitle.toLowerCase();
  const modTitle = prov.parentModuleTitle.toLowerCase();
  const content = prov.content.toLowerCase();
  const structuredExtras = [
    ...prov.conditions,
    ...prov.eligibilityRequirements,
    ...prov.exceptions
  ].join(' ').toLowerCase();

  // Exact phrase / multi-word title matches
  if (normalizedQuery.length >= 4 && (provTitle.includes(normalizedQuery) || subTitle.includes(normalizedQuery))) {
    score += 60;
  }
  if (normalizedQuery.length >= 4 && content.includes(normalizedQuery)) {
    score += 35;
  }

  // Provision & module keyword matches
  for (const kw of prov.keywords) {
    const cleanKw = kw.toLowerCase().trim();
    if (!cleanKw) continue;
    if (normalizedQuery.includes(cleanKw)) {
      score += 24;
    } else if (expandedTerms.includes(cleanKw)) {
      score += 10;
    }
  }

  // Primary query token scoring across fields
  for (const token of primaryTokens) {
    const regex = new RegExp(`\\b${escapeRegExp(token)}`, 'g');
    if (provTitle.includes(token)) score += 18;
    if (subTitle.includes(token)) score += 14;
    if (modTitle.includes(token)) score += 10;
    if (structuredExtras.includes(token)) score += 12;
    const bodyMatches = (content.match(regex) || []).length;
    score += Math.min(bodyMatches * 4, 24);
  }

  // Semantic synonym expansion boost (smaller weight than exact tokens)
  for (const term of expandedTerms) {
    if (primaryTokens.includes(term)) continue;
    if (term.length < 4) continue;
    if (provTitle.includes(term) || subTitle.includes(term)) score += 6;
    if (content.includes(term) || structuredExtras.includes(term)) score += 4;
  }

  return score;
}

// Retrieve relevant provisions & parent categories from active modular knowledge base
export function retrievePolicyContext(
  query: string,
  categories: PolicyCategory[],
  allowedRole: PolicyRole
): {
  matchedCategories: PolicyCategory[];
  matchedProvisions: PolicyProvision[];
  citations: PolicyCitation[];
} {
  const normalizedQuery = query.toLowerCase().trim();
  const primaryTokens = normalizePolicyText(normalizedQuery)
    .split(/\s+/)
    .filter(t => t.length > 2 && !STOP_WORDS.has(t));
  const expandedTerms = expandQueryTerms(primaryTokens, normalizedQuery);

  const accessibleCategories = categories
    .filter(c => (allowedRole === 'employee' ? true : c.policyType === 'consultant'))
    .map(hydrateCategoryStructure);

  if (accessibleCategories.length === 0) {
    return { matchedCategories: [], matchedProvisions: [], citations: [] };
  }

  const allProvisions = flattenProvisions(accessibleCategories);
  const scoredProvisions = allProvisions.map(prov => ({
    prov,
    score: scoreProvision(prov, normalizedQuery, primaryTokens, expandedTerms)
  }));

  scoredProvisions.sort((a, b) => b.score - a.score);

  // Require positive relevance score; if query is general overview ("overview", "all policies"), allow top modules
  const isOverviewQuery = /\b(overview|all policies|summary of|list of policies)\b/i.test(normalizedQuery);
  const relevantScored = isOverviewQuery
    ? scoredProvisions.slice(0, 6)
    : scoredProvisions.filter(item => item.score >= 8).slice(0, 5);

  const matchedProvisions = relevantScored.map(r => r.prov);

  // Collect corresponding unique parent categories in relevance order
  const catMap = new Map(accessibleCategories.map(c => [c.id, c]));
  const matchedCategories: PolicyCategory[] = [];
  const seenCatIds = new Set<string>();
  for (const prov of matchedProvisions) {
    if (!seenCatIds.has(prov.parentModuleId)) {
      const cat = catMap.get(prov.parentModuleId);
      if (cat) {
        seenCatIds.add(cat.id);
        matchedCategories.push(cat);
      }
    }
  }

  const citations: PolicyCitation[] = matchedProvisions.map(prov => {
    const parentCat = catMap.get(prov.parentModuleId);
    const subtopic = parentCat?.subtopics?.find(s => s.id === prov.subtopicId);
    const sectionLabel = subtopic?.code ? `Section ${subtopic.code}` : prov.subtopicTitle;
    return {
      categoryId: prov.parentModuleId,
      title: `${prov.parentModuleTitle} — ${prov.title}`,
      pageNumber: prov.sourcePageNumber,
      snippet: prov.content.slice(0, 200),
      policyType: prov.policyType,
      documentId: prov.documentId,
      documentName: prov.documentName,
      moduleId: prov.parentModuleId,
      moduleTitle: prov.parentModuleTitle,
      subtopicId: prov.subtopicId,
      subtopicTitle: prov.subtopicTitle,
      provisionId: prov.id,
      provisionTitle: prov.title,
      sourceReference: `${prov.policyType === 'consultant' ? 'Consultant Policy Book' : 'Employee Policy Book'} — ${sectionLabel}, Page ${prov.sourcePageNumber}`,
      highlightText: prov.content.split(/\r?\n/)[0]?.slice(0, 120) || prov.title,
      pageNumbers: prov.pageNumbers && prov.pageNumbers.length > 0 ? prov.pageNumbers : [prov.sourcePageNumber]
    };
  });

  return { matchedCategories, matchedProvisions, citations };
}

// Validate employee ID against company roster / standard pattern
export function validateEmployeeId(id: string): boolean {
  if (!id) return false;
  const cleanId = id.trim().toUpperCase();

  const pattern = /^INS-(EMP-)?[0-9]{3,5}$/i;
  if (pattern.test(cleanId)) return true;

  return INSIGHTE_COMPANY_PROFILE.verifiedEmployeeIds.includes(cleanId);
}

// Fallback answer generator grounded strictly in retrieved provisions when Gemini API is unavailable
export function generateLocalPolicyResponse(
  query: string,
  categories: PolicyCategory[],
  role: PolicyRole
): { text: string; citations: PolicyCitation[] } {
  const { matchedProvisions, citations } = retrievePolicyContext(query, categories, role);

  if (matchedProvisions.length === 0) {
    return {
      text: `The uploaded ${role.toUpperCase()} policy knowledge base does not contain sufficient information directly addressing your question. Please contact your Insighte Case Coordinator or HR at ${INSIGHTE_COMPANY_PROFILE.supportEmail}.`,
      citations: []
    };
  }

  const primary = matchedProvisions[0];
  const lines: string[] = [
    `Based on **${primary.documentName}** (${primary.parentModuleTitle} › ${primary.subtopicTitle}, Page ${primary.sourcePageNumber}):\n`,
    `### Relevant Policy Provisions`
  ];

  for (const prov of matchedProvisions.slice(0, 3)) {
    lines.push(`\n**${prov.title}** *(Page ${prov.sourcePageNumber})*`);
    lines.push(prov.content);
    if (prov.eligibilityRequirements.length > 0) {
      lines.push(`- **Eligibility:** ${prov.eligibilityRequirements.join('; ')}`);
    }
    if (prov.conditions.length > 0) {
      lines.push(`- **Conditions:** ${prov.conditions.join('; ')}`);
    }
    if (prov.exceptions.length > 0) {
      lines.push(`- **Exceptions:** ${prov.exceptions.join('; ')}`);
    }
  }

  lines.push(`\nSources:`);
  citations.slice(0, 3).forEach(c => {
    lines.push(`- [${c.sourceReference || `${c.documentName} — Page ${c.pageNumber}`}]`);
  });

  return {
    text: lines.join('\n'),
    citations
  };
}
