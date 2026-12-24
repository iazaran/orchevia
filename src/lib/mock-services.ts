/**
 * Three of the services that come with the app, for the browser preview. The
 * file is what `services.rs` makes of them; a Rust test keeps it so.
 */

import services from './mock-services.json';
import type {
  ActionForm,
  ActionInfo,
  FoundActions,
  Service,
  ServiceAction,
  ServiceInfo,
} from './services';

const SERVICES = services as unknown as {
  info: ServiceInfo;
  service: Service;
  infos: ActionInfo[];
  actions: ServiceAction[];
}[];

const fits = (text: string, query: string): boolean =>
  query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.toLowerCase().includes(word));

export const mockFindServices = (query: string): ServiceInfo[] =>
  SERVICES.map(({ info }) => info).filter((info) =>
    fits(`${info.name} ${info.about}`, query),
  );

export function mockOpenService(source: string, query: string): FoundActions {
  const found = SERVICES.find(({ info }) => info.source === source);
  if (found === undefined)
    throw new Error('The preview knows only the services in this list.');
  const actions = found.infos.filter((action) =>
    fits(`${action.name} ${action.group} ${action.about}`, query),
  );
  return { service: found.service, actions, total: actions.length };
}

export function mockServiceAction(
  source: string,
  id: string,
  asked: boolean,
): ActionForm | null {
  const found = SERVICES.find(({ info }) => info.source === source);
  if (found === undefined && source.startsWith('orchevia:'))
    throw new Error('This service is not known.');
  if (found === undefined && !asked) return null;
  const action = found?.actions.find((one) => one.id === id);
  if (found === undefined || action === undefined)
    throw new Error('The service no longer describes this action. Choose another one.');
  return { service: found.service, action };
}
