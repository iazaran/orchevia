// Nobody knows the latitude of their town. This looks it up by name (v1.2.0).
import { useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { placesIn, type FoundPlace } from '../lib/places';

export function PlaceFinder({
  onPick,
}: {
  onPick: (place: FoundPlace) => void;
}): React.JSX.Element {
  const id = useId();
  const [name, setName] = useState('');
  const [places, setPlaces] = useState<FoundPlace[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const find = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setChosen('');
    try {
      const answer = await getBackend().tryWebRequest(
        {
          url: 'https://geocoding-api.open-meteo.com/v1/search',
          query: [
            { name: 'name', value: name.trim() },
            { name: 'count', value: '6' },
          ],
          keep: 'raw',
        },
        {},
      );
      setPlaces(placesIn(answer.text));
    } catch (err) {
      setPlaces(null);
      setError(errorMessage(err));
    }
    setBusy(false);
  };
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        Which place?
      </label>
      <div className="step-row">
        <input
          id={id}
          className="input"
          value={name}
          placeholder="Name of the town or a postcode"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && name.trim() !== '') void find();
          }}
        />
        <button
          type="button"
          className="btn"
          disabled={busy || name.trim() === ''}
          onClick={() => {
            void find();
          }}
        >
          {busy ? 'Looking…' : 'Look it up'}
        </button>
      </div>
      <div role="status">
        {places !== null && places.length > 0 && (
          <div className="place-list">
            {places.map((place) => (
              <button
                key={`${place.latitude} ${place.longitude}`}
                type="button"
                className="btn btn-inline"
                aria-pressed={chosen === place.name}
                onClick={() => {
                  setChosen(place.name);
                  onPick(place);
                }}
              >
                {place.name}
              </button>
            ))}
          </div>
        )}
        {places?.length === 0 && (
          <span className="field-hint">
            No place has this name. Try the next larger town.
          </span>
        )}
        {chosen !== '' && (
          <span className="field-hint">
            The two numbers below are now those of {chosen}.
          </span>
        )}
      </div>
      {error !== null && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
