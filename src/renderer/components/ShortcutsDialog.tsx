import { Fragment } from 'react';
import { SHORTCUTS } from '../shortcut-list';
import { Modal } from './Modal';

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" label="Keyboard shortcuts" className="narrow" onClose={onClose}>
      <table className="keys-table">
        <tbody>
          {SHORTCUTS.map((g) => (
            <Fragment key={g.title}>
              <tr>
                <th colSpan={2}>{g.title}</th>
              </tr>
              {g.keys.map(([keys, does]) => (
                <tr key={keys}>
                  <td>
                    <kbd>{keys}</kbd>
                  </td>
                  <td>{does}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
