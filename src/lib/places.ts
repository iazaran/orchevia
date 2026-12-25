export interface FoundPlace {
  /** `Berlin, Germany` */
  name: string;
  latitude: string;
  longitude: string;
}

/** The places in an answer of the Open-Meteo place search. */
export function placesIn(answer: string): FoundPlace[] {
  let data: unknown;
  try {
    data = JSON.parse(answer);
  } catch {
    return [];
  }
  const results = (data as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  return results.flatMap((item: Record<string, unknown> | null) => {
    const { name, admin1, country, latitude, longitude } = item ?? {};
    if (typeof latitude !== 'number' || typeof longitude !== 'number') return [];
    const parts = [name, admin1, country].filter(
      (part, at, all): part is string =>
        typeof part === 'string' && all.indexOf(part) === at,
    );
    return [
      {
        name: parts.join(', '),
        latitude: String(latitude),
        longitude: String(longitude),
      },
    ];
  });
}
