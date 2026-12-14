export { dataFileName } from '../models/wizard';

/** Preserve complete URLs (including query strings); never construct a download location. */
export function dataFileUri(file: { fileName: string; downloadUrl?: string }): string {
  return file.downloadUrl?.trim() || (/^(?:https?|ftps?):\/\//i.test(file.fileName.trim()) ? file.fileName.trim() : '');
}
