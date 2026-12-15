import { createRoot } from 'react-dom/client';
import '../styles/base.css';
import './rebase.css';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { RebaseApp } from './RebaseApp';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <RebaseApp />
  </ErrorBoundary>,
);
