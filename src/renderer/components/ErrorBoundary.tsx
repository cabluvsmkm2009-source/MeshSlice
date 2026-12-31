import { Component, type ErrorInfo, type ReactNode } from 'react';
import { logPageError } from '../page-errors';
import { useStore } from '../store';

interface Props {
  /** What this part of the window is, for the message. */
  name: string;
  /** The whole window: the message fills it and offers to save the project. */
  whole?: boolean;
  /** A new value tries again, for example the item the user opened next. */
  resetKey?: unknown;
  children: ReactNode;
}

/** Keeps a fault in one part of the window from taking the rest with it. */
export class ErrorBoundary extends Component<Props, { error: string | null }> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(err: unknown): { error: string } {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  componentDidCatch(err: unknown, info: ErrorInfo): void {
    console.error(`${this.props.name} stopped working:`, err, info.componentStack);
    logPageError(err);
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error !== null && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render(): ReactNode {
    const { name, whole, children } = this.props;
    if (this.state.error === null) return children;
    return (
      <div className={`part-failed ${whole ? 'whole' : ''}`} role="alert">
        <strong>{name} stopped working.</strong>
        <p className="muted small">
          {whole
            ? 'Your models are still in memory. Save the project first, then try again.'
            : 'The rest of the window still works, and your models are safe.'}
        </p>
        <p className="muted small">Error: {this.state.error}</p>
        <div className="print-actions">
          {whole && (
            <button className="btn primary" onClick={() => void useStore.getState().saveProject()}>
              Save project
            </button>
          )}
          <button className="btn" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      </div>
    );
  }
}
