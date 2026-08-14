export interface StoredImage {
  storageKey: string;
  thumbnailKey: string;
  sha256: string;
  mimeType: string;
  byteSize: number;
  width?: number;
  height?: number;
}

export interface PrivateImageStorage {
  upload(input: {
    buffer: Buffer;
    declaredMimeType?: string;
  }): Promise<StoredImage>;
  read(storageKey: string): Promise<Buffer>;
  delete(storageKey: string): Promise<void>;
}

export const PRIVATE_IMAGE_STORAGE = Symbol('PRIVATE_IMAGE_STORAGE');
