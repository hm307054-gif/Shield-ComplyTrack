export function matchesControl(control, search) {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  return [
    control.id, control.name, control.description, control.owner, control.task_note,
    control.evidence_example, ...Object.values(control.reference_codes),
  ].some(value => value?.toLowerCase().includes(query));
}

export function controlPage(controls, requested, size = 20) {
  const pages = Math.max(1, Math.ceil(controls.length / size));
  const number = Math.min(requested, pages);
  const offset = (number - 1) * size;
  const rows = controls.slice(offset, offset + size);
  return { rows, pages, number, offset, count: controls.length };
}
