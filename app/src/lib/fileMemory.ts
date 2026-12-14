/**
 * Immediately copies a picked File into an in-memory ArrayBuffer-backed File.
 * Prevents Android WebView from throwing NotReadableError when OS permission
 * popups (like GPS dialogs) revoke temporary content:// URI grants mid-flow.
 */
export async function materializeFileInRam(rawFile: File): Promise<File> {
  const buf = await rawFile.arrayBuffer();
  return new File([buf], rawFile.name || `photo_${Date.now()}.jpg`, {
    type: rawFile.type || 'image/jpeg',
    lastModified: rawFile.lastModified || Date.now(),
  });
}