/**
 * Strict Student Profile Photo Validation Utility
 * Enforces exact 100 KB (102,400 bytes) maximum limit, JPG/JPEG/PNG extensions,
 * MIME type matching, and binary file header inspection before preview or upload.
 */
export const MAX_PHOTO_SIZE_BYTES = 102400; // 100 KB (102,400 bytes)
export const MAX_PHOTO_SIZE_LABEL = '100 KB';
export const PHOTO_SIZE_EXCEEDED_ERROR = 'Image size must be 100 KB or less. Please select a smaller image.';

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png'];
const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png'];

/**
 * Inspects file magic bytes to prevent disguised non-image files.
 */
async function hasValidImageHeader(file) {
  if (typeof file.slice !== 'function') {
    return true;
  }
  const headerBuf = await file.slice(0, 8).arrayBuffer();
  const bytes = new Uint8Array(headerBuf);
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
  const isPng =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4E &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0D &&
    bytes[5] === 0x0A &&
    bytes[6] === 0x1A &&
    bytes[7] === 0x0A;

  if (file.type === 'image/jpeg') return isJpeg;
  if (file.type === 'image/png') return isPng;
  return isJpeg || isPng;
}

/**
 * Strictly validates a selected student profile photo prior to preview or upload.
 * Rejects any file > 100 KB (102,400 bytes), non-JPG/JPEG/PNG types, or disguised headers.
 * Returns { success: true, file } or { success: false, error }.
 */
export async function validateProfilePhoto(file) {
  if (!file) {
    return { success: false, error: 'No image file selected.' };
  }

  const fileName = String(file.name || '').toLowerCase().trim();
  const hasValidExt = ALLOWED_EXTENSIONS.some((ext) => fileName.endsWith(ext));

  if (!ALLOWED_MIME_TYPES.includes(file.type) || (fileName && !hasValidExt)) {
    return {
      success: false,
      error: 'Invalid file format. Only JPG, JPEG, and PNG images are supported.'
    };
  }

  if (file.size === 0) {
    return {
      success: false,
      error: 'Selected image file is empty. Please select a valid JPG or PNG image.'
    };
  }

  if (file.size > MAX_PHOTO_SIZE_BYTES) {
    return {
      success: false,
      error: PHOTO_SIZE_EXCEEDED_ERROR
    };
  }

  try {
    const validHeader = await hasValidImageHeader(file);
    if (!validHeader) {
      return {
        success: false,
        error: 'Invalid image content. Only authentic JPG, JPEG, and PNG files are permitted.'
      };
    }
  } catch {
    return {
      success: false,
      error: 'Unable to read image file. Please select a valid JPG or PNG image.'
    };
  }

  return { success: true, file };
}

export const prepareProfilePhoto = validateProfilePhoto;
