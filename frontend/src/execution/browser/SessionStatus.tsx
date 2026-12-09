import type { SessionStatusProps } from '../react/presentation'
import BrowserProgress from './Progress'

export default function BrowserSessionStatus({ running, resetting, error, reset }: SessionStatusProps) {
  return <div style={{ margin: 8 }}>
    <p>Linux stays ready between Runs. Each Run starts a new Node process and browser.
      Files and processes outside the Run folder persist until Reset or 15 idle minutes.</p>
    <p>External websites need a configured network relay. The supplied example works offline.</p>
    <button onClick={reset} disabled={running || resetting}>
      {resetting ? 'Resetting Linux…' : 'Reset Linux'}
    </button>
    {error && <p role="alert">{error}</p>}
    <BrowserProgress />
  </div>
}
