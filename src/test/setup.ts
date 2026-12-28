import '@testing-library/jest-dom/vitest';

import { createElement } from 'react';
import { beforeEach, expect } from 'vitest';
import { configure, render } from '@testing-library/react';
import { NoticeHost } from '../components/Notice';
import { useAppStore } from '../store';

// What appears in a moment may take longer on a busy computer.
configure({ asyncUtilTimeout: 5000 });

beforeEach(() => {
  useAppStore.setState({ uiNotices: [], typedRequests: {}, typedTasks: {} });
  if (expect.getState().testPath?.includes('/components/'))
    render(createElement(NoticeHost));
});
