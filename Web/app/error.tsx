"use client";

import "./location.css";

export default function WorkspaceError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="auth-shell"><section className="auth-card" role="alert">
    <span className="brand-mark">H</span>
    <h1>Could not display the workspace</h1>
    <p>Try loading this screen again. Check saved records before repeating an action that was already submitted.</p>
    <button className="primary" onClick={reset}>Try again</button>
    <button className="secondary-button" onClick={() => window.location.reload()}>Reload website</button>
  </section></main>;
}
