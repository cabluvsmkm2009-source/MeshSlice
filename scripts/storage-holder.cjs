// Stands in for a copy of MeshSlice Studio older than 0.8.1 that is still open: it has the page storage of the
// data folder locked, and does not take the single-copy lock. Used by path-check.ts.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadFile(path.join(__dirname, 'storage-holder.html'));
  await win.webContents.executeJavaScript(`localStorage.setItem('holder', String(Date.now()))`);
  console.log('holding');
});
