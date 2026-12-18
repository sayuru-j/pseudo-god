import React from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

function App() {
  return (
    <main className="game-shell">
      <iframe title="Pseudo God" src={`${import.meta.env.BASE_URL}game/index.html`} allow="fullscreen; autoplay; gamepad" allowFullScreen />
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
