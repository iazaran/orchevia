/**
 * What a column says about a supplier, by its name in each language of the app
 * (`of_supplier` in the core; `src/test/records.json` pins both).
 */
import { columnKey } from './table-file';

const words = (all: string): readonly string[] => all.split(' ');

const NAME = words(
  'supplier suppliername seller sellername vendor vendorname company companyname',
);
const VAT = words(
  'suppliervat suppliervatnumber suppliervatid sellervat sellervatnumber sellervatid vendorvat vendorvatnumber vatnumber vatid',
);
/** The English name, and the same in the other languages. */
const SAME: readonly (readonly [string, readonly string[]])[] = [
  ['supplier', words('fournisseur leverancier lieferant proveedor')],
  [
    'suppliername',
    words(
      'nomdufournisseur nomfournisseur naamleverancier leveranciersnaam lieferantenname nombredelproveedor nombreproveedor',
    ),
  ],
  ['vendor', words('vendeur verkoper verkaufer verkaeufer vendedor')],
  ['company', words('entreprise societe bedrijf firma unternehmen empresa')],
  ['name', words('nom naam nombre')],
  [
    'vatnumber',
    words(
      'numerodetva numerotva ndetva ntva btwnummer btwnr ustidnr ustid umsatzsteuerid mwstnummer mwstnr numerodeiva numeroiva',
    ),
  ],
  [
    'vat',
    words(
      'tva montanttva montantdelatva btw btwbedrag mwst mwstbetrag ust umsatzsteuer mehrwertsteuer iva importeiva',
    ),
  ],
];
const IN_FRONT = words(
  'leveranciers leverancier lieferanten lieferant fournisseur proveedor',
);
const BEHIND = words('dufournisseur fournisseur delproveedor proveedor');

const same = (word: string): string | undefined =>
  SAME.find(([, all]) => all.includes(word))?.[0];

function english(key: string): string {
  // Letters without their accents.
  const word = key
    .normalize('NFD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/º/g, 'o');
  const front = IN_FRONT.find((who) => word.startsWith(who));
  const behind = BEHIND.find((who) => word.endsWith(who));
  const ofSupplier = (rest: string | undefined): string | undefined => {
    const what = rest === undefined ? undefined : same(rest);
    return what === undefined ? undefined : `supplier${what}`;
  };
  return (
    same(word) ??
    ofSupplier(front === undefined ? undefined : word.slice(front.length)) ??
    ofSupplier(behind === undefined ? undefined : word.slice(0, -behind.length)) ??
    key
  );
}

export function ofSupplier(column: string): 'name' | 'vat' | null {
  const name = english(columnKey(column));
  if (VAT.includes(name)) return 'vat';
  return NAME.includes(name) ? 'name' : null;
}
