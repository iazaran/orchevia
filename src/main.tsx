import './lib/older-webkit';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { StartProblemScreen } from './components/StartProblemScreen';
import { START_PROBLEM_HASH } from './lib/start-problem';
import './styles.css';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element.');

createRoot(root).render(
  <StrictMode>
    {window.location.hash === START_PROBLEM_HASH ? (
      <StartProblemScreen>
        <App />
      </StartProblemScreen>
    ) : (
      <App />
    )}
  </StrictMode>,
);
