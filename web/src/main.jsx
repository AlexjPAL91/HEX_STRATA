import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import { DEMO } from './api.js';
import App from './App.jsx';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter-tight/700.css';
import '@fontsource/inter-tight/800.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import './styles.css';

// If a page fails, say so and offer a way back, instead of leaving a blank screen.
class Safe extends React.Component {
  constructor(p) { super(p); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error(error); }
  render() {
    if (!this.state.error) return this.props.children;
    const home = () => { this.setState({ error: null }); if (DEMO) window.location.hash = '#/'; else window.location.assign('/'); };
    return (<div style={{ maxWidth: 560, margin: '12vh auto', padding: 24, fontFamily: 'Inter, system-ui, sans-serif', color: '#16205B' }}>
      <h1 style={{ fontSize: 28, margin: '0 0 8px' }}>This page didn’t load</h1>
      <p style={{ color: '#5B6480', lineHeight: 1.5 }}>Something on this page went wrong. The rest of Strata is fine.</p>
      <p style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: 12, color: '#A1361B', background: '#F6E9E5', padding: 10, borderRadius: 8, wordBreak: 'break-word' }}>{String(this.state.error?.message || this.state.error)}</p>
      <button onClick={home} style={{ font: 'inherit', fontWeight: 600, padding: '10px 18px', borderRadius: 999, border: '1px solid #16205B', background: '#16205B', color: '#fff', cursor: 'pointer' }}>Go to the home page</button>
    </div>);
  }
}

createRoot(document.getElementById('root')).render(<React.StrictMode><Safe>{DEMO ? <HashRouter><App /></HashRouter> : <BrowserRouter><App /></BrowserRouter>}</Safe></React.StrictMode>);
