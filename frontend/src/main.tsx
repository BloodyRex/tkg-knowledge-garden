import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'

// Note: StrictMode is intentionally omitted — its dev double-mount re-initialises
// Cytoscape instances and causes duplicate graph rendering.
createRoot(document.getElementById('root')!).render(<App />)
