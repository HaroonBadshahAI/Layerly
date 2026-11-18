import {createRoot} from 'react-dom/client';
import {installBrowserEnvironmentGuards} from './utils/browserGuard';
import App from './App.tsx';
import './index.css';

installBrowserEnvironmentGuards();

createRoot(document.getElementById('root')!).render(<App />);
