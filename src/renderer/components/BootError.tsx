import type { JSX } from 'react';

export function BootError({ error }: { error: unknown }): JSX.Element {
  const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
  return (
    <div className="boot-error" role="alert">
      <h2>MeshSlice Studio could not start</h2>
      <pre>{text}</pre>
    </div>
  );
}
