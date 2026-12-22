import { createRoot } from 'react-dom/client';
import App from './App';
import './style.css';

// Sáng/tối theo hệ thống, như popup cũ
const dark = matchMedia('(prefers-color-scheme: dark)');
const theme = () => document.documentElement.classList.toggle('dark', dark.matches);
theme();
dark.addEventListener('change', theme);

createRoot(document.getElementById('root')!).render(<App />);
