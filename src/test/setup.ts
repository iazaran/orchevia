import '@testing-library/jest-dom/vitest';

import { createElement } from 'react';
import { beforeEach, expect } from 'vitest';
import { configure, render } from '@testing-library/react';
import { NoticeHost } from '../components/Notice';
import { __forgetTypedForTests } from '../lib/typed-drafts';
import { useAppStore } from '../store';

// What appears in a moment may take longer on a busy computer.
configure({ asyncUtilTimeout: 5000 });

beforeEach(() => {
  useAppStore.setState({ uiNotices: [], typedRequests: {}, typedTasks: {} });
  __forgetTypedForTests();
  if (expect.getState().testPath?.includes('/components/'))
    render(createElement(NoticeHost));
});
