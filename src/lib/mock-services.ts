/**
 * Two sample services for the browser preview, searched as `services.rs`
 * searches the real ones. The preview contacts nobody.
 */

import type {
  ActionForm,
  FoundActions,
  Service,
  ServiceAction,
  ServiceField,
  ServiceInfo,
} from './services';

const field = (
  place: ServiceField['place'],
  name: string,
  label: string,
  more: Partial<ServiceField> = {},
): ServiceField => ({
  place,
  path: name.split('.'),
  label,
  kind: 'text',
  required: false,
  ...more,
});

const SERVICES: { info: ServiceInfo; service: Service; actions: ServiceAction[] }[] = [
  {
    info: {
      name: 'Weather',
      about: 'Forecast for any place in the world. Free, without a key.',
      source: 'orchevia:weather',
      origin: 'everyday',
      updated: '',
    },
    service: {
      name: 'Weather',
      about: 'Forecast for any place in the world. Free, without a key.',
      source: 'orchevia:weather',
      base: 'https://weather.example.com/v1',
      signIn: null,
    },
    actions: [
      {
        id: 'get /forecast/{place}',
        name: 'Get the weather forecast',
        group: '',
        method: 'get',
        path: '/forecast/{place}',
        about: 'The days ahead for one place.',
        fields: [
          field('path', 'place', 'Place', {
            required: true,
            help: 'Name of the town.',
            example: 'Berlin',
          }),
          field('query', 'days', 'Days', {
            kind: 'number',
            help: 'How many days, up to 16.',
            example: '7',
          }),
          field('query', 'unit', 'Unit', { choices: ['celsius', 'fahrenheit'] }),
        ],
      },
    ],
  },
  {
    info: {
      name: 'Website',
      about: 'Posts and comments of your own website.',
      source: 'orchevia:website',
      origin: 'service',
      updated: '',
    },
    service: {
      name: 'Website',
      about: 'Posts and comments of your own website.',
      source: 'orchevia:website',
      base: '{site}/api',
      signIn: { type: 'bearer' },
      keyHelp: 'You find the key in the settings of your website.',
      server: [
        field('server', 'site', 'Site', {
          required: true,
          help: 'Address of your website, such as https://www.example.com.',
        }),
      ],
    },
    actions: [
      {
        id: 'post /posts',
        name: 'Write a post',
        group: 'Posts',
        method: 'post',
        path: '/posts',
        about: 'A draft, unless you choose to publish it.',
        fields: [
          field('body', 'title', 'Title', { required: true, help: 'The headline.' }),
          field('body', 'status', 'Status', {
            required: true,
            choices: ['draft', 'publish'],
            preset: 'draft',
          }),
          field('body', 'tags', 'Tags', { kind: 'list' }),
          field('body', 'author.id', 'Id', { kind: 'number' }),
        ],
      },
      {
        id: 'get /comments',
        name: 'Read the latest comments',
        group: 'Comments',
        method: 'get',
        path: '/comments',
        about: 'Newest first.',
        fields: [],
      },
    ],
  },
];

const words = (query: string): string[] =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '');
const fits = (text: string, query: string): boolean =>
  words(query).every((word) => text.toLowerCase().includes(word));

function known(source: string): (typeof SERVICES)[number] {
  const found = SERVICES.find(({ info }) => info.source === source);
  if (found === undefined)
    throw new Error(
      'No service description was found at this address. The preview contacts nobody.',
    );
  return found;
}

export const mockFindServices = (query: string): ServiceInfo[] =>
  SERVICES.map(({ info }) => info).filter((info) =>
    fits(`${info.name} ${info.about}`, query),
  );

export function mockOpenService(source: string, query: string): FoundActions {
  const { service, actions } = known(source);
  const found = actions.filter((action) =>
    fits(`${action.name} ${action.group} ${action.about ?? ''} ${action.path}`, query),
  );
  return {
    service,
    actions: found.map((action) => ({
      id: action.id,
      name: action.name,
      group: action.group,
      about: action.about ?? '',
      sends: action.method !== 'get',
    })),
    total: found.length,
  };
}

export function mockServiceAction(source: string, id: string): ActionForm {
  const { service, actions } = known(source);
  const action = actions.find((one) => one.id === id);
  if (action === undefined)
    throw new Error('The service no longer describes this action. Choose another one.');
  return { service, action };
}
