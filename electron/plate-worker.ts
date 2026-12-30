import { parentPort, workerData } from 'node:worker_threads';
import { writePlateFiles, type PlateFilesJob } from './plate-files';

parentPort?.postMessage(writePlateFiles(workerData as PlateFilesJob));
