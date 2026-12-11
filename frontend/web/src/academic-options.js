import { useEffect, useState } from 'react';

import { P, can, isSchool } from './permissions.js';

const ENTITIES = ['sessions', 'standards', 'sections', 'courses', 'batches', 'subjects'];

/**
 * Loads the institute's academic structure once (first 100 of each, which covers real institutes) for
 * pickers. Returns null while loading; empty lists when the academics module or permission is missing.
 */
export function useAcademicOptions(client, context, revision = 0) {
  const [options, setOptions] = useState(null);
  const allowed =
    context.modules?.academics === 'ENABLED' && can(context, P.MANAGE_ACADEMICS, P.VIEW_CLASSES, P.MANAGE_STUDENTS);
  useEffect(() => {
    let live = true;
    const empty = Object.fromEntries(ENTITIES.map((e) => [e, []]));
    if (!allowed) {
      setOptions(empty);
      return undefined;
    }
    Promise.all(
      ENTITIES.map((e) =>
        client
          .call(`/academics/${e}?limit=100&sortBy=name&sortOrder=asc`)
          .then(({ data }) => data)
          .catch(() => []),
      ),
    ).then((lists) => live && setOptions(Object.fromEntries(ENTITIES.map((e, i) => [e, lists[i]]))));
    return () => {
      live = false;
    };
  }, [client, allowed, revision]);
  return options;
}

export const toOptions = (rows = []) => rows.map((r) => ({ value: r.id, label: r.name }));

export const nameOf = (rows = [], id) => rows.find((r) => r.id === id)?.name;

/** Human label for a student's class: "Class 5 – A" or "JEE – Morning". */
export function placementLabel(options, row) {
  if (!options) return '—';
  if (row.standardId) {
    const section = nameOf(options.sections, row.sectionId);
    return [nameOf(options.standards, row.standardId), section].filter(Boolean).join(' – ');
  }
  if (row.courseId) {
    const batch = nameOf(options.batches, row.batchId);
    return [nameOf(options.courses, row.courseId), batch].filter(Boolean).join(' – ');
  }
  return 'Not placed';
}

/** Placement fields for forms: schools use standard + section, coaching uses course + batch. */
export function placementFields(context, options, { withSession = true, withSections = true, withRoll = true } = {}) {
  if (!options) return [];
  const fields = [];
  if (withSession && options.sessions.length) {
    fields.push({
      name: 'academicSessionId',
      label: 'Academic session',
      type: 'select',
      optional: true,
      options: toOptions(options.sessions),
    });
  }
  if (isSchool(context)) {
    fields.push({
      name: 'standardId',
      label: 'Class',
      type: 'select',
      optional: true,
      options: toOptions(options.standards),
    });
    if (withSections) {
      fields.push({
        name: 'sectionId',
        label: 'Section',
        type: 'select',
        optional: true,
        visible: (v) => Boolean(v.standardId),
        options: [],
        resetOn: 'standardId',
        optionsFor: (v) => toOptions(options.sections.filter((s) => s.standardId === v.standardId)),
      });
    }
  } else {
    fields.push({
      name: 'courseId',
      label: 'Course',
      type: 'select',
      optional: true,
      options: toOptions(options.courses),
    });
    fields.push({
      name: 'batchId',
      label: 'Batch',
      type: 'select',
      optional: true,
      visible: (v) => Boolean(v.courseId),
      options: [],
      resetOn: 'courseId',
      optionsFor: (v) => toOptions(options.batches.filter((b) => b.courseId === v.courseId)),
    });
  }
  if (withRoll) fields.push({ name: 'rollNumber', label: 'Roll number', optional: true, max: 20 });
  return fields;
}

/**
 * Sections (schools) or batches (coaching) as picker entries: { key, sectionId | batchId, label }, labelled
 * "Class 6 – A" or "JEE – Morning" and sorted by class order then name.
 */
export function groupOptions(context, options) {
  if (!options) return [];
  if (isSchool(context)) {
    const order = new Map(options.standards.map((s) => [s.id, s.displayOrder ?? 0]));
    return options.sections
      .map((s) => ({
        key: 'section:' + s.id,
        sectionId: s.id,
        standardId: s.standardId,
        label: `${nameOf(options.standards, s.standardId) ?? '?'} – ${s.name}`,
        order: order.get(s.standardId) ?? 0,
      }))
      .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  }
  return options.batches
    .map((b) => ({
      key: 'batch:' + b.id,
      batchId: b.id,
      courseId: b.courseId,
      label: `${nameOf(options.courses, b.courseId) ?? '?'} – ${b.name}`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Query string for a picked group: "sectionId=…" or "batchId=…". */
export const groupQuery = (group) => (group.sectionId ? `sectionId=${group.sectionId}` : `batchId=${group.batchId}`);
