/**
 * Profile Photo Validation & Compression Utility
 * Matches private Supabase Storage bucket constraint (100 KB max, JPEG/PNG).
 */
export const MAX_PHOTO_SIZE_BYTES = 102400; // 100 KB
export const MAX_PHOTO_SIZE_LABEL = '100 KB';

const ALLOWED_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Validates and, if necessary, compresses/converts an image File to fit within 100 KB JPEG/PNG.
 * Returns { success: true, file } or { success: false, error }.
 */
export async function prepareProfilePhoto(file) {
  if (!file) {
    return { success: false, error: 'No image file selected.' };
  }

  if (!ALLOWED_INPUT_TYPES.includes(file.type)) {
    return {
      success: false,
      error: 'Invalid file format. Only JPEG and PNG images are supported.'
    };
  }

  // Upload directly without re-encoding if already JPEG/PNG within 100 KB
  if ((file.type === 'image/jpeg' || file.type === 'image/png') && file.size <= MAX_PHOTO_SIZE_BYTES) {
    return { success: true, file };
  }

  // Compress/resize on canvas progressively to fit within 100 KB
  try {
    const img = await loadImageFromFile(file);

    // If original PNG/JPEG is slightly over 100KB or WebP, encode cleanly as JPEG
    const maxDimensions = [800, 600, 480, 360, 280];
    const qualities = [0.85, 0.72, 0.60, 0.48, 0.36];

    for (const maxDim of maxDimensions) {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.max(1, Math.round((height * maxDim) / width));
          width = maxDim;
        } else {
          width = Math.max(1, Math.round((width * maxDim) / height));
          height = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      // White background prevents transparent PNG pixels turning black in JPEG
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      for (const quality of qualities) {
        const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
        if (blob && blob.size <= MAX_PHOTO_SIZE_BYTES) {
          const baseName = (file.name || 'profile-photo').replace(/\.[^/.]+$/, '');
          const compressedFile = new File([blob], `${baseName}.jpg`, {
            type: 'image/jpeg'
          });
          return { success: true, file: compressedFile };
        }
      }
    }

    return {
      success: false,
      error: `Image exceeds the ${MAX_PHOTO_SIZE_LABEL} limit even after compression. Please choose a smaller photo.`
    };
  } catch (err) {
    return {
      success: false,
      error: `Failed to process image. Please select a JPEG or PNG photo under ${MAX_PHOTO_SIZE_LABEL}.`
    };
  }
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode image'));
      img.src = event.target.result;
    };
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}
