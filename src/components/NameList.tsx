import './NameList.css';

/** Names that do not fit in a sentence, all of them, folded away. */
export function NameList({
  names,
}: {
  names: readonly string[];
}): React.JSX.Element | null {
  if (names.length === 0) return null;
  return (
    <details className="name-list">
      <summary>Show all {names.length}</summary>
      <ul>
        {names.map((name, index) => (
          <li key={index}>{name}</li>
        ))}
      </ul>
    </details>
  );
}
