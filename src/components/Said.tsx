/**
 * A sentence of the app with words of a person in it. The sentence runs in the
 * direction of the app, and what stands in quotes in its own.
 */
export function Said({ children }: { children: string }): React.JSX.Element {
  return (
    <>
      {children
        .split(/(“[^”]*”)/u)
        .map((part, index) => (index % 2 === 0 ? part : <bdi key={index}>{part}</bdi>))}
    </>
  );
}
