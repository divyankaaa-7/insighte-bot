import {
  DocumentDuplicateInfo,
  DocumentPage,
  DraftPolicyModule,
  DraftProvisionItem,
  DraftSubtopicItem,
  DuplicateMatchStatus,
  PolicyCategory,
  PolicyDocumentRecord,
  PolicyProvision,
  PolicyRole,
  PolicySubtopic
} from '../types';
import {
  computeFingerprint,
  computeTextJaccardSimilarity,
  createProvisionVersionSnapshot,
  flattenProvisions,
  hydrateCategoryStructure,
  normalizeHeadingText,
  normalizePolicyText,
  rebuildCategoryDerivedFields
} from './policyHierarchy';

export function areModuleTitlesSimilar(titleA: string, titleB: string): boolean {
  const normA = normalizeHeadingText(titleA);
  const normB = normalizeHeadingText(titleB);

  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const wordsListA = normA.split(/\s+/).filter(w => w.length > 1);
  const wordsListB = normB.split(/\s+/).filter(w => w.length > 1);

  if (wordsListA.length >= 2 && wordsListB.length >= 2) {
    if (normA.includes(normB) || normB.includes(normA)) {
      return true;
    }
  }

  const wordsA = new Set(normA.split(/\s+/).filter(w => w.length > 2));
  const wordsB = new Set(normB.split(/\s+/).filter(w => w.length > 2));
  if (wordsA.size === 0 || wordsB.size === 0) return false;

  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }
  const union = new Set([...wordsA, ...wordsB]).size;
  return union > 0 && (intersection / union) >= 0.72;
}

/**
 * Splits plain text into logical pages when native PDF page markers aren't present.
 */
export function buildPagesFromPlainText(rawText: string, approxCharsPerPage = 2800): DocumentPage[] {
  const text = (rawText || '').trim();
  if (!text) return [];

  // Prefer explicit form-feed splits if present
  if (text.includes('\f')) {
    const ffPages = text
      .split('\f')
      .map(chunk => chunk.trim())
      .filter(Boolean);
    if (ffPages.length > 0) {
      return ffPages.map((pText, idx) => ({ pageNumber: idx + 1, text: pText }));
    }
  }

  // Check for explicit "Page N" line markers
  const pageMarkerRegex = /(?:^|\n)\s*(?:---\s*\[?ORIGINAL\s+)?Page\s+(\d+)\b[^\n]*\n/gi;
  const markers: { pageNum: number; index: number; endOfMarker: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = pageMarkerRegex.exec(text)) !== null) {
    const pageNum = parseInt(match[1], 10);
    if (Number.isFinite(pageNum) && pageNum > 0) {
      markers.push({ pageNum, index: match.index, endOfMarker: match.index + match[0].length });
    }
  }
  if (markers.length >= 2) {
    const pages: DocumentPage[] = [];
    for (let i = 0; i < markers.length; i++) {
      const start = markers[i].endOfMarker;
      const end = i + 1 < markers.length ? markers[i + 1].index : text.length;
      const slice = text.slice(start, end).trim();
      if (slice) {
        pages.push({ pageNumber: markers[i].pageNum, text: slice });
      }
    }
    if (pages.length > 0) return pages;
  }

  // Otherwise split cleanly on paragraph boundaries
  if (text.length <= approxCharsPerPage) {
    return [{ pageNumber: 1, text }];
  }

  const paragraphs = text.split(/\n{2,}/);
  const pages: DocumentPage[] = [];
  let buffer = '';
  let pageNum = 1;

  for (const para of paragraphs) {
    if (buffer && buffer.length + para.length + 2 > approxCharsPerPage) {
      pages.push({ pageNumber: pageNum++, text: buffer.trim() });
      buffer = para;
    } else {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    }
  }
  if (buffer.trim()) {
    pages.push({ pageNumber: pageNum, text: buffer.trim() });
  }
  return pages;
}

export function formatPagesWithMarkers(pages: DocumentPage[]): string {
  if (!pages || pages.length === 0) return '';
  return pages
    .map(p => `--- [ORIGINAL PAGE ${p.pageNumber}] ---\n${p.text}`)
    .join('\n\n');
}

/**
 * Document-level duplicate & similarity detection against active policy-linked documents.
 */
export function detectDocumentDuplicate(
  rawText: string,
  policyType: PolicyRole,
  fileName: string,
  existingDocuments: PolicyDocumentRecord[],
  activePolicies: PolicyCategory[]
): DocumentDuplicateInfo {
  const contentHash = computeFingerprint(rawText.trim());
  const normalizedHash = computeFingerprint(normalizePolicyText(rawText));

  // Only compare against documents of same policyType that still have active modules in activePolicies
  const activeDocIds = new Set(
    activePolicies
      .filter(p => p.policyType === policyType && p.documentId)
      .map(p => p.documentId as string)
  );
  const candidateDocs = existingDocuments.filter(
    doc => doc.policyType === policyType && !doc.id.startsWith('builtin-') && activeDocIds.has(doc.id)
  );

  for (const doc of candidateDocs) {
    if (doc.contentHash === contentHash || doc.normalizedHash === normalizedHash) {
      return {
        status: 'exact_duplicate',
        similarityScore: 1,
        matchedDocumentId: doc.id,
        matchedFileName: doc.fileName,
        matchedUploadedAt: doc.uploadedAt,
        message: `This document matches "${doc.fileName}" (uploaded ${doc.uploadedAt.slice(0, 10)}) identically.`
      };
    }
  }

  let bestMatch: { doc: PolicyDocumentRecord; score: number } | null = null;
  for (const doc of candidateDocs) {
    const docText = doc.pages.map(p => p.text).join('\n\n');
    const score = computeTextJaccardSimilarity(docText, rawText);
    if (!bestMatch || score > bestMatch.score) {
      bestMatch = { doc, score };
    }
  }

  if (bestMatch && bestMatch.score >= 0.72) {
    return {
      status: 'partial_update',
      similarityScore: Number(bestMatch.score.toFixed(2)),
      matchedDocumentId: bestMatch.doc.id,
      matchedFileName: bestMatch.doc.fileName,
      matchedUploadedAt: bestMatch.doc.uploadedAt,
      message: `High overlap (${Math.round(bestMatch.score * 100)}%) with existing document "${bestMatch.doc.fileName}". New and modified provisions will be isolated for review.`
    };
  }

  if (bestMatch && bestMatch.score >= 0.45) {
    return {
      status: 'similar_document',
      similarityScore: Number(bestMatch.score.toFixed(2)),
      matchedDocumentId: bestMatch.doc.id,
      matchedFileName: bestMatch.doc.fileName,
      matchedUploadedAt: bestMatch.doc.uploadedAt,
      message: `Moderate similarity (${Math.round(bestMatch.score * 100)}%) with "${bestMatch.doc.fileName}". Provision-level deduplication will flag matching rules.`
    };
  }

  return {
    status: 'new',
    similarityScore: bestMatch ? Number(bestMatch.score.toFixed(2)) : 0,
    message: `New ${policyType} policy document "${fileName}". Ready for modular review.`
  };
}

function normalizeArrayField(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item || '').trim()).filter(Boolean);
}

/**
 * Merges and deduplicates modular AI extractions across document chunks.
 */
export function deduplicateModularExtractions(rawModules: any[]): any[] {
  const mergedModules: any[] = [];

  for (const mod of rawModules) {
    if (!mod || typeof mod.title !== 'string' || !mod.title.trim()) continue;
    const rawSubtopics = Array.isArray(mod.subtopics) ? mod.subtopics : [];
    if (rawSubtopics.length === 0 && typeof mod.content !== 'string') continue;

    // Fallback if model returned legacy flat category shape inside array
    const normalizedSubtopics = rawSubtopics.length > 0
      ? rawSubtopics
      : [{
          code: '1.1',
          title: mod.title.trim(),
          summary: typeof mod.summary === 'string' ? mod.summary.trim() : '',
          sourcePageNumber: Number(mod.pageNumber) || 1,
          provisions: [{
            title: mod.title.trim(),
            content: String(mod.content || '').trim(),
            conditions: [],
            eligibilityRequirements: [],
            exceptions: [],
            keywords: normalizeArrayField(mod.keywords),
            sourcePageNumber: Number(mod.pageNumber) || 1,
            confidence: mod.confidence
          }]
        }];

    const existingIdx = mergedModules.findIndex(m => areModuleTitlesSimilar(m.title, mod.title));
    if (existingIdx < 0) {
      mergedModules.push({
        ...mod,
        title: mod.title.trim(),
        summary: typeof mod.summary === 'string' ? mod.summary.trim() : '',
        keywords: normalizeArrayField(mod.keywords).map(k => k.toLowerCase()),
        subtopics: normalizedSubtopics.map((s: any) => ({
          ...s,
          title: String(s.title || mod.title).trim(),
          provisions: Array.isArray(s.provisions) ? [...s.provisions] : []
        }))
      });
      continue;
    }

    const target = mergedModules[existingIdx];
    if (mod.summary && mod.summary.length > (target.summary?.length || 0)) {
      target.summary = mod.summary.trim();
    }
    const kwSet = new Set<string>([...(target.keywords || []), ...normalizeArrayField(mod.keywords).map(k => k.toLowerCase())]);
    target.keywords = Array.from(kwSet);

    for (const incomingSub of normalizedSubtopics) {
      if (!incomingSub || typeof incomingSub.title !== 'string') continue;
      const incomingProvs = Array.isArray(incomingSub.provisions) ? incomingSub.provisions : [];
      const existingSub = target.subtopics.find((s: any) => areModuleTitlesSimilar(s.title, incomingSub.title));
      if (!existingSub) {
        target.subtopics.push({
          ...incomingSub,
          title: incomingSub.title.trim(),
          provisions: [...incomingProvs]
        });
      } else {
        for (const incProv of incomingProvs) {
          if (!incProv || typeof incProv.content !== 'string' || !incProv.content.trim()) continue;
          const incNorm = normalizePolicyText(`${incProv.title || ''} ${incProv.content}`);
          const dupProv = existingSub.provisions.find((ep: any) => {
            const epNorm = normalizePolicyText(`${ep.title || ''} ${ep.content || ''}`);
            return epNorm === incNorm || computeTextJaccardSimilarity(ep.content || '', incProv.content) >= 0.92;
          });
          if (!dupProv) {
            existingSub.provisions.push(incProv);
          } else {
            const existingPages = Array.isArray(dupProv.pageNumbers) ? dupProv.pageNumbers : [Number(dupProv.sourcePageNumber) || 1];
            const incPage = Number(incProv.sourcePageNumber) || 1;
            if (!existingPages.includes(incPage)) existingPages.push(incPage);
            dupProv.pageNumbers = existingPages.sort((a: number, b: number) => a - b);
          }
        }
      }
    }
  }

  return mergedModules;
}

function extractNumericTokens(text: string): string[] {
  return (text || '').match(/\b\d+(?:\.\d+)?%?\b/g) || [];
}

function detectPotentialConflictReason(existing: PolicyProvision, incomingContent: string, ambiguityFlag?: string): string | undefined {
  if (ambiguityFlag && ambiguityFlag.trim()) {
    return ambiguityFlag.trim();
  }
  const oldNums = extractNumericTokens(existing.content);
  const newNums = extractNumericTokens(incomingContent);
  const oldSet = new Set(oldNums);
  const newSet = new Set(newNums);
  const changedNums = newNums.filter(n => !oldSet.has(n));
  const removedNums = oldNums.filter(n => !newSet.has(n));
  if (changedNums.length > 0 || removedNums.length > 0) {
    return `Numeric limits or durations differ (previous: ${removedNums.join(', ') || 'none'}; uploaded: ${changedNums.join(', ') || 'none'}).`;
  }
  const negationRegex = /\b(not|never|prohibited|must not|shall not|cannot|excluded|ineligible)\b/i;
  if (negationRegex.test(existing.content) !== negationRegex.test(incomingContent)) {
    return 'Permissive vs. prohibitive wording changed compared to existing provision.';
  }
  return undefined;
}

/**
 * Performs multi-level (module + provision) deterministic & similarity comparison against
 * active policies to classify every extracted provision as new, exact_duplicate, modified, or conflict.
 */
export function classifyExtractedModules(
  mergedRawModules: any[],
  policyType: PolicyRole,
  fileName: string,
  documentId: string,
  activePolicies: PolicyCategory[]
): {
  modules: DraftPolicyModule[];
  stats: {
    totalModules: number;
    totalSubtopics: number;
    totalProvisions: number;
    newCount: number;
    duplicateCount: number;
    modifiedCount: number;
    conflictCount: number;
  };
} {
  const timestamp = Date.now();
  const sameTypeModules = activePolicies
    .filter(p => p.policyType === policyType)
    .map(hydrateCategoryStructure);
  const existingProvisions = flattenProvisions(sameTypeModules);

  let newCount = 0;
  let duplicateCount = 0;
  let modifiedCount = 0;
  let conflictCount = 0;
  let totalSubtopics = 0;
  let totalProvisions = 0;

  const modules: DraftPolicyModule[] = [];

  mergedRawModules.forEach((rawMod, modIndex) => {
    const modTitle = String(rawMod.title || `Policy Module ${modIndex + 1}`).trim();
    const matchedMod = sameTypeModules.find(m => areModuleTitlesSimilar(m.title, modTitle));
    const draftModuleId = `draft-mod-${policyType}-${timestamp}-${modIndex}`;

    const rawSubtopics = Array.isArray(rawMod.subtopics) ? rawMod.subtopics : [];
    const draftSubtopics: DraftSubtopicItem[] = [];

    rawSubtopics.forEach((rawSub: any, subIndex: number) => {
      const subTitle = String(rawSub.title || modTitle).trim();
      const rawProvs = Array.isArray(rawSub.provisions) ? rawSub.provisions : [];
      const draftProvisions: DraftProvisionItem[] = [];

      rawProvs.forEach((rawProv: any, provIndex: number) => {
        const provTitle = String(rawProv.title || subTitle).trim();
        const provContent = String(rawProv.content || '').trim();
        if (!provContent) return;

        const sourcePageNumber =
          typeof rawProv.sourcePageNumber === 'number' && rawProv.sourcePageNumber > 0
            ? Math.floor(rawProv.sourcePageNumber)
            : typeof rawSub.sourcePageNumber === 'number' && rawSub.sourcePageNumber > 0
            ? Math.floor(rawSub.sourcePageNumber)
            : typeof rawMod.pageNumber === 'number' && rawMod.pageNumber > 0
            ? Math.floor(rawMod.pageNumber)
            : 1;

        const pageNumbers: number[] = Array.isArray(rawProv.pageNumbers) && rawProv.pageNumbers.length > 0
          ? Array.from(new Set<number>(rawProv.pageNumbers.map((n: any) => Math.max(1, Math.floor(Number(n) || sourcePageNumber))))).sort((a, b) => a - b)
          : [sourcePageNumber];

        const conditions = normalizeArrayField(rawProv.conditions);
        const eligibilityRequirements = normalizeArrayField(rawProv.eligibilityRequirements);
        const exceptions = normalizeArrayField(rawProv.exceptions);
        const keywords = Array.from(new Set([
          ...normalizeArrayField(rawProv.keywords).map(k => k.toLowerCase()),
          ...normalizeArrayField(rawMod.keywords).map(k => k.toLowerCase())
        ]));
        const ambiguityFlag = typeof rawProv.ambiguityFlag === 'string' && rawProv.ambiguityFlag.trim()
          ? rawProv.ambiguityFlag.trim()
          : undefined;

        const normContent = normalizePolicyText(provContent);
        const normFull = normalizePolicyText(`${provTitle} ${provContent}`);
        const normContentHash = computeFingerprint(normContent);
        const normFullHash = computeFingerprint(normFull);

        // 1. Exact deterministic match check across all existing provisions in same policyType
        let exactMatch: PolicyProvision | undefined = existingProvisions.find(ep => {
          const epNormContent = normalizePolicyText(ep.content);
          const epNormFull = normalizePolicyText(`${ep.title} ${ep.content}`);
          return (
            epNormContent === normContent ||
            epNormFull === normFull ||
            (ep.normalizedHash && (ep.normalizedHash === normFullHash || ep.normalizedHash === normContentHash))
          );
        });

        let matchStatus: DuplicateMatchStatus = 'new';
        let similarityScore = 0;
        let previousProvision: PolicyProvision | undefined;
        let matchedProvisionId: string | undefined;
        let matchedModuleId: string | undefined = matchedMod?.id;
        let matchedSubtopicId: string | undefined;
        let conflictReason: string | undefined;

        if (exactMatch) {
          matchStatus = 'exact_duplicate';
          similarityScore = 1;
          previousProvision = exactMatch;
          matchedProvisionId = exactMatch.id;
          matchedModuleId = exactMatch.parentModuleId;
          matchedSubtopicId = exactMatch.subtopicId;
          duplicateCount++;
        } else {
          // 2. Semantic/token similarity & title match check for modifications or conflicts
          let bestCandidate: { ep: PolicyProvision; combined: number; contentSim: number; titleExact: boolean } | null = null;
          const normProvTitle = normalizeHeadingText(provTitle);
          const normSubTitle = normalizeHeadingText(subTitle);

          for (const ep of existingProvisions) {
            const epNormTitle = normalizeHeadingText(ep.title);
            const titleSim = computeTextJaccardSimilarity(provTitle, ep.title);
            const subTitleSim = computeTextJaccardSimilarity(subTitle, ep.subtopicTitle);
            const contentSim = computeTextJaccardSimilarity(provContent, ep.content);
            const titleExact =
              (Boolean(normProvTitle) && normProvTitle === epNormTitle) ||
              (Boolean(normSubTitle) && normSubTitle === normalizeHeadingText(ep.subtopicTitle) && titleSim >= 0.45);

            const sameModuleBoost = matchedMod && ep.parentModuleId === matchedMod.id ? 0.12 : 0;
            const combined = Math.max(
              contentSim,
              (titleSim * 0.45) + (contentSim * 0.55) + sameModuleBoost,
              titleExact ? 0.65 + (contentSim * 0.35) : 0
            );

            if (!bestCandidate || combined > bestCandidate.combined) {
              bestCandidate = { ep, combined, contentSim, titleExact };
            }
          }

          if (
            bestCandidate &&
            (bestCandidate.contentSim >= 0.88 ||
              (bestCandidate.titleExact && bestCandidate.contentSim >= 0.28) ||
              bestCandidate.combined >= 0.64)
          ) {
            // Very high similarity (>= 0.94 with no numeric/negation change) -> treat as exact_duplicate
            const conflictNote = detectPotentialConflictReason(bestCandidate.ep, provContent, ambiguityFlag);
            if (bestCandidate.contentSim >= 0.94 && !conflictNote) {
              matchStatus = 'exact_duplicate';
              similarityScore = Number(bestCandidate.contentSim.toFixed(2));
              previousProvision = bestCandidate.ep;
              matchedProvisionId = bestCandidate.ep.id;
              matchedModuleId = bestCandidate.ep.parentModuleId;
              matchedSubtopicId = bestCandidate.ep.subtopicId;
              duplicateCount++;
            } else {
              // Modified or conflicting provision
              const crossModuleConflict =
                matchedMod &&
                bestCandidate.ep.parentModuleId !== matchedMod.id &&
                Boolean(conflictNote);
              matchStatus = crossModuleConflict || Boolean(ambiguityFlag) ? 'conflict' : 'modified';
              similarityScore = Number(bestCandidate.combined.toFixed(2));
              previousProvision = bestCandidate.ep;
              matchedProvisionId = bestCandidate.ep.id;
              matchedModuleId = bestCandidate.ep.parentModuleId;
              matchedSubtopicId = bestCandidate.ep.subtopicId;
              conflictReason = conflictNote || 'Provision wording differs from existing active rule.';
              if (matchStatus === 'conflict') conflictCount++;
              else modifiedCount++;
            }
          } else if (ambiguityFlag) {
            matchStatus = 'conflict';
            conflictReason = ambiguityFlag;
            conflictCount++;
          } else {
            matchStatus = 'new';
            newCount++;
          }
        }

        totalProvisions++;
        const sourceReference = `${fileName} — ${rawSub.code ? `Section ${rawSub.code}, ` : ''}Page ${sourcePageNumber}`;
        draftProvisions.push({
          id: `draft-prov-${policyType}-${timestamp}-${modIndex}-${subIndex}-${provIndex}`,
          title: provTitle,
          content: provContent,
          conditions,
          eligibilityRequirements,
          exceptions,
          keywords,
          sourcePageNumber,
          pageNumbers,
          sourceReference,
          ambiguityFlag,
          confidence: typeof rawProv.confidence === 'number'
            ? Math.min(1, Math.max(0, rawProv.confidence))
            : 0.88,
          approved: false,
          edited: false,
          matchStatus,
          similarityScore,
          matchedProvisionId,
          matchedModuleId,
          matchedSubtopicId,
          previousProvision,
          conflictReason
        });
      });

      if (draftProvisions.length > 0) {
        totalSubtopics++;
        draftSubtopics.push({
          id: `draft-sub-${policyType}-${timestamp}-${modIndex}-${subIndex}`,
          code: typeof rawSub.code === 'string' && rawSub.code.trim() ? rawSub.code.trim() : `${modIndex + 1}.${subIndex + 1}`,
          title: subTitle,
          summary: typeof rawSub.summary === 'string' ? rawSub.summary.trim() : undefined,
          sourcePageNumber: draftProvisions[0].sourcePageNumber,
          provisions: draftProvisions
        });
      }
    });

    if (draftSubtopics.length > 0) {
      const allModuleProvs = draftSubtopics.flatMap(s => s.provisions);
      const hasNew = allModuleProvs.some(p => p.matchStatus === 'new');
      const hasModified = allModuleProvs.some(p => p.matchStatus === 'modified');
      const hasConflict = allModuleProvs.some(p => p.matchStatus === 'conflict');
      const moduleMatchStatus: DuplicateMatchStatus = hasConflict
        ? 'conflict'
        : hasModified
        ? 'modified'
        : !hasNew && allModuleProvs.every(p => p.matchStatus === 'exact_duplicate')
        ? 'exact_duplicate'
        : matchedMod && hasNew
        ? 'modified'
        : 'new';

      modules.push({
        id: draftModuleId,
        title: modTitle,
        categoryName: typeof rawMod.categoryName === 'string' && rawMod.categoryName.trim() ? rawMod.categoryName.trim() : modTitle,
        policyType,
        pageNumber: draftSubtopics[0].sourcePageNumber,
        summary: typeof rawMod.summary === 'string' && rawMod.summary.trim()
          ? rawMod.summary.trim()
          : draftSubtopics.map(s => s.title).join(', '),
        keywords: Array.from(new Set([
          ...normalizeArrayField(rawMod.keywords).map(k => k.toLowerCase()),
          ...allModuleProvs.flatMap(p => p.keywords)
        ])).slice(0, 15),
        confidence: typeof rawMod.confidence === 'number' ? Math.min(1, Math.max(0, rawMod.confidence)) : 0.88,
        matchStatus: moduleMatchStatus,
        matchedModuleId: matchedMod?.id,
        subtopics: draftSubtopics
      });
    }
  });

  return {
    modules,
    stats: {
      totalModules: modules.length,
      totalSubtopics,
      totalProvisions,
      newCount,
      duplicateCount,
      modifiedCount,
      conflictCount
    }
  };
}

/**
 * Merges approved modular drafts (new provisions + approved updates to modified provisions)
 * into activePolicies without creating duplicate modules/subtopics/provisions and preserving version history.
 */
export function commitApprovedDraftModules(
  existingPolicies: PolicyCategory[],
  draftModules: DraftPolicyModule[],
  documentRecord: PolicyDocumentRecord
): {
  updatedPolicies: PolicyCategory[];
  addedCount: number;
  updatedCount: number;
  linkedModuleIds: string[];
} {
  const now = new Date().toISOString().slice(0, 10);
  const nextPolicies = existingPolicies.map(hydrateCategoryStructure);
  let addedCount = 0;
  let updatedCount = 0;
  const linkedModuleIds = new Set<string>();

  for (const draftMod of draftModules) {
    const approvedProvisions = draftMod.subtopics.flatMap(sub =>
      sub.provisions
        .filter(p => p.approved)
        .map(prov => ({ sub, prov }))
    );
    if (approvedProvisions.length === 0) continue;

    // 1. Handle updates to existing provisions (modified / conflict mapped to matchedProvisionId)
    const newItemsToPlace: { sub: DraftSubtopicItem; prov: DraftProvisionItem }[] = [];

    for (const item of approvedProvisions) {
      const { sub, prov } = item;
      if (
        (prov.matchStatus === 'modified' || prov.matchStatus === 'conflict') &&
        prov.matchedProvisionId
      ) {
        let updatedExisting = false;
        for (let mIdx = 0; mIdx < nextPolicies.length; mIdx++) {
          const mod = nextPolicies[mIdx];
          if (mod.policyType !== draftMod.policyType) continue;
          const subtopics = mod.subtopics || [];
          for (let sIdx = 0; sIdx < subtopics.length; sIdx++) {
            const pIdx = subtopics[sIdx].provisions.findIndex(ep => ep.id === prov.matchedProvisionId);
            if (pIdx >= 0) {
              const existingProv = subtopics[sIdx].provisions[pIdx];
              const snapshot = createProvisionVersionSnapshot(
                existingProv,
                `Updated from "${documentRecord.fileName}" (${prov.matchStatus})`
              );
              const nextHistory = [...(existingProv.versionHistory || []), snapshot];
              const updatedProv: PolicyProvision = {
                ...existingProv,
                documentId: documentRecord.id,
                documentName: documentRecord.fileName,
                title: prov.title.trim(),
                content: prov.content.trim(),
                conditions: [...prov.conditions],
                eligibilityRequirements: [...prov.eligibilityRequirements],
                exceptions: [...prov.exceptions],
                keywords: [...prov.keywords],
                sourcePageNumber: prov.sourcePageNumber,
                pageNumbers: prov.pageNumbers && prov.pageNumbers.length > 0 ? prov.pageNumbers : [prov.sourcePageNumber],
                sourceReference: prov.sourceReference || `${documentRecord.fileName} — Page ${prov.sourcePageNumber}`,
                lastUpdated: now,
                version: (existingProv.version || 1) + 1,
                contentHash: computeFingerprint(prov.content.trim()),
                normalizedHash: computeFingerprint(normalizePolicyText(`${prov.title} ${prov.content}`)),
                ambiguityFlag: prov.ambiguityFlag,
                versionHistory: nextHistory
              };
              subtopics[sIdx].provisions[pIdx] = updatedProv;
              nextPolicies[mIdx] = rebuildCategoryDerivedFields({
                ...mod,
                subtopics: [...subtopics],
                version: (mod.version || 1) + 1
              });
              linkedModuleIds.add(mod.id);
              updatedExisting = true;
              updatedCount++;
              break;
            }
          }
          if (updatedExisting) break;
        }
        if (updatedExisting) continue;
      }

      newItemsToPlace.push(item);
    }

    if (newItemsToPlace.length === 0) continue;

    // 2. Place genuinely new provisions into matching existing module or create a new module
    let targetModuleIdx = draftMod.matchedModuleId
      ? nextPolicies.findIndex(m => m.id === draftMod.matchedModuleId && m.policyType === draftMod.policyType)
      : -1;
    if (targetModuleIdx < 0) {
      targetModuleIdx = nextPolicies.findIndex(
        m => m.policyType === draftMod.policyType && areModuleTitlesSimilar(m.title, draftMod.title)
      );
    }

    if (targetModuleIdx >= 0) {
      const targetMod = nextPolicies[targetModuleIdx];
      const existingSubtopics: PolicySubtopic[] = (targetMod.subtopics || []).map(s => ({
        ...s,
        provisions: [...s.provisions]
      }));

      for (const { sub, prov } of newItemsToPlace) {
        let targetSub = existingSubtopics.find(es => areModuleTitlesSimilar(es.title, sub.title));
        if (!targetSub) {
          targetSub = {
            id: `${targetMod.id}__sub_${Date.now()}_${existingSubtopics.length + 1}`,
            moduleId: targetMod.id,
            code: sub.code || `${targetMod.pageNumber}.${existingSubtopics.length + 1}`,
            title: sub.title,
            summary: sub.summary,
            sourcePageNumber: sub.sourcePageNumber,
            provisions: []
          };
          existingSubtopics.push(targetSub);
        }

        // Prevent duplicate provision insertion even if approved twice
        const provNormHash = computeFingerprint(normalizePolicyText(`${prov.title} ${prov.content}`));
        const alreadyPresent = targetSub.provisions.some(
          ep => ep.id === prov.id || ep.normalizedHash === provNormHash
        );
        if (alreadyPresent) continue;

        const newProvision: PolicyProvision = {
          id: `prov-${draftMod.policyType}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          documentId: documentRecord.id,
          policyType: draftMod.policyType,
          categoryName: draftMod.categoryName || targetMod.categoryName || targetMod.title,
          parentModuleId: targetMod.id,
          parentModuleTitle: targetMod.title,
          subtopicId: targetSub.id,
          subtopicTitle: targetSub.title,
          title: prov.title.trim(),
          content: prov.content.trim(),
          conditions: [...prov.conditions],
          eligibilityRequirements: [...prov.eligibilityRequirements],
          exceptions: [...prov.exceptions],
          keywords: [...prov.keywords],
          documentName: documentRecord.fileName,
          sourcePageNumber: prov.sourcePageNumber,
          pageNumbers: prov.pageNumbers && prov.pageNumbers.length > 0 ? prov.pageNumbers : [prov.sourcePageNumber],
          sourceReference: prov.sourceReference || `${documentRecord.fileName} — Page ${prov.sourcePageNumber}`,
          lastUpdated: now,
          version: 1,
          contentHash: computeFingerprint(prov.content.trim()),
          normalizedHash: provNormHash,
          ambiguityFlag: prov.ambiguityFlag,
          versionHistory: []
        };
        targetSub.provisions.push(newProvision);
        addedCount++;
      }

      nextPolicies[targetModuleIdx] = rebuildCategoryDerivedFields({
        ...targetMod,
        subtopics: existingSubtopics,
        version: (targetMod.version || 1) + 1
      });
      linkedModuleIds.add(targetMod.id);
    } else {
      // Create a brand-new Parent Policy Module (PolicyCategory)
      const newModuleId = `mod-${draftMod.policyType}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nextBookOrder = nextPolicies.filter(p => p.policyType === draftMod.policyType).length + 1;

      const groupedBySub = new Map<string, { sub: DraftSubtopicItem; provs: DraftProvisionItem[] }>();
      for (const { sub, prov } of newItemsToPlace) {
        if (!groupedBySub.has(sub.id)) {
          groupedBySub.set(sub.id, { sub, provs: [] });
        }
        groupedBySub.get(sub.id)!.provs.push(prov);
      }

      const subtopics: PolicySubtopic[] = Array.from(groupedBySub.values()).map(({ sub, provs }, sIdx) => {
        const subId = `${newModuleId}__sub_${sIdx + 1}`;
        const builtProvs: PolicyProvision[] = provs.map((prov, pIdx) => {
          addedCount++;
          return {
            id: `${subId}__prov_${pIdx + 1}`,
            documentId: documentRecord.id,
            policyType: draftMod.policyType,
            categoryName: draftMod.categoryName || draftMod.title,
            parentModuleId: newModuleId,
            parentModuleTitle: draftMod.title,
            subtopicId: subId,
            subtopicTitle: sub.title,
            title: prov.title.trim(),
            content: prov.content.trim(),
            conditions: [...prov.conditions],
            eligibilityRequirements: [...prov.eligibilityRequirements],
            exceptions: [...prov.exceptions],
            keywords: [...prov.keywords],
            documentName: documentRecord.fileName,
            sourcePageNumber: prov.sourcePageNumber,
            pageNumbers: prov.pageNumbers && prov.pageNumbers.length > 0 ? prov.pageNumbers : [prov.sourcePageNumber],
            sourceReference: prov.sourceReference || `${documentRecord.fileName} — Page ${prov.sourcePageNumber}`,
            lastUpdated: now,
            version: 1,
            contentHash: computeFingerprint(prov.content.trim()),
            normalizedHash: computeFingerprint(normalizePolicyText(`${prov.title} ${prov.content}`)),
            ambiguityFlag: prov.ambiguityFlag,
            versionHistory: []
          };
        });

        return {
          id: subId,
          moduleId: newModuleId,
          code: sub.code || `${nextBookOrder}.${sIdx + 1}`,
          title: sub.title,
          summary: sub.summary,
          sourcePageNumber: builtProvs[0]?.sourcePageNumber || sub.sourcePageNumber,
          provisions: builtProvs
        };
      });

      const firstPage = subtopics[0]?.provisions[0]?.sourcePageNumber || draftMod.pageNumber || 1;
      const newModule: PolicyCategory = rebuildCategoryDerivedFields({
        id: newModuleId,
        title: draftMod.title,
        categoryName: draftMod.categoryName || draftMod.title,
        policyType: draftMod.policyType,
        pageNumber: nextBookOrder,
        sourcePageNumber: firstPage,
        documentId: documentRecord.id,
        documentName: documentRecord.fileName,
        sourceReference: `${documentRecord.fileName} — Page ${firstPage}`,
        lastUpdated: now,
        summary: draftMod.summary,
        content: '',
        keywords: [...draftMod.keywords],
        version: 1,
        subtopics
      });

      nextPolicies.push(newModule);
      linkedModuleIds.add(newModule.id);
    }
  }

  return {
    updatedPolicies: nextPolicies,
    addedCount,
    updatedCount,
    linkedModuleIds: Array.from(linkedModuleIds)
  };
}
