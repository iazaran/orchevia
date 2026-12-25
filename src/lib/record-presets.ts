/** Fields to begin with, and the words for them. */

import type { FieldType, RecordField, RecordOutcome } from './records';

export const FIELD_NAMES: Record<FieldType, string> = {
  text: 'Text',
  whole: 'Whole number',
  amount: 'Amount',
  currency: 'Currency',
  date: 'Date',
  yesNo: 'Yes or no',
  source: 'Where it comes from',
};

/** What an entry is beside the table, in words, and the look of its mark. */
export const OUTCOME_NAMES: Record<RecordOutcome, { label: string; look: string }> = {
  ready: { label: 'New', look: 'status-succeeded' },
  duplicate: { label: 'Already there', look: 'status-skipped' },
  revised: { label: 'Changed', look: 'status-paused' },
  incomplete: { label: 'Something is missing', look: 'status-paused' },
  unclear: { label: 'Not clear', look: 'status-paused' },
  unusual: { label: 'Unusual', look: 'status-paused' },
};

const source: RecordField = { name: 'Source', type: 'source' };
const amount: RecordField[] = [
  { name: 'Amount', type: 'amount', required: true },
  { name: 'Currency', type: 'currency', required: true },
];

export const RECORD_PRESETS: { id: string; label: string; fields: RecordField[] }[] = [
  {
    id: 'invoice',
    label: 'Invoices',
    fields: [
      source,
      { name: 'Supplier', type: 'text', key: true },
      { name: 'Number', type: 'text', key: true },
      { name: 'Date', type: 'date', required: true },
      ...amount,
      { name: 'Due', type: 'date' },
    ],
  },
  {
    id: 'order',
    label: 'Orders',
    fields: [
      source,
      { name: 'Order number', type: 'text', key: true },
      { name: 'Customer', type: 'text', required: true },
      { name: 'Date', type: 'date', required: true },
      ...amount,
    ],
  },
  {
    id: 'booking',
    label: 'Bookings',
    fields: [
      source,
      { name: 'Booking number', type: 'text', key: true },
      { name: 'Guest', type: 'text', required: true },
      { name: 'Arrival', type: 'date', required: true },
      { name: 'Departure', type: 'date', required: true },
    ],
  },
  {
    id: 'applicant',
    label: 'Applicants',
    fields: [
      source,
      { name: 'Email', type: 'text', key: true },
      { name: 'Position', type: 'text', key: true },
      { name: 'Name', type: 'text', required: true },
      { name: 'Applied on', type: 'date' },
    ],
  },
];

export const presetFields = (id: string): RecordField[] =>
  structuredClone(RECORD_PRESETS.find((one) => one.id === id)?.fields ?? []);
