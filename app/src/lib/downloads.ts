import { Capacitor, registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

interface DownloadsSaverPlugin {
  saveBase64File(options: {
    filename: string;
    mimeType: string;
    base64Data: string;
  }): Promise<{ saved: boolean; path: string; uri: string }>;
}

const DownloadsSaver = registerPlugin<DownloadsSaverPlugin>('DownloadsSaver');

export async function saveBase64ToDownloads(
  filename: string,
  mimeType: string,
  base64Data: string
): Promise<string> {
  if (!Capacitor.isNativePlatform()) {
    return filename;
  }
  try {
    const res = await DownloadsSaver.saveBase64File({ filename, mimeType, base64Data });
    return res.path || `Downloads/${filename}`;
  } catch (err) {
    console.warn('Direct MediaStore Downloads save failed, falling back to share sheet:', err);
    await Filesystem.writeFile({
      path: filename,
      data: base64Data,
      directory: Directory.Cache,
    });
    const { uri } = await Filesystem.getUri({
      path: filename,
      directory: Directory.Cache,
    });
    await Share.share({ title: filename, url: uri, dialogTitle: `Save ${filename}` });
    return filename;
  }
}