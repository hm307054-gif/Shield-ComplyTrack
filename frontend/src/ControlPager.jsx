export default function ControlPager({ page, onChange }) {
  const { offset, rows, count, number, pages } = page;
  if (pages === 1) return null;
  return (
    <nav className="control-pager" aria-label="Control pages">
      <span aria-live="polite">{offset + 1}–{offset + rows.length} of {count} controls</span>
      <button type="button" className="secondary-button" disabled={number === 1}
        onClick={() => onChange(number - 1)}>Previous</button>
      <select aria-label="Control page" className="control-select" value={number}
        onChange={event => onChange(Number(event.target.value))}>
        {Array.from({ length: pages }, (_, i) => (
          <option key={i} value={i + 1}>Page {i + 1} of {pages}</option>
        ))}
      </select>
      <button type="button" className="secondary-button" disabled={number === pages}
        onClick={() => onChange(number + 1)}>Next</button>
    </nav>
  );
}
