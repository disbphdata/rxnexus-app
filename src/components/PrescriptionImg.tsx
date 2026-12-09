import React, { forwardRef, useEffect, useState } from 'react';
import { cachedImageSrc, resolveImageSrc } from '../utils/prescriptionStorage';

type Props = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> & { value?: string | null };

/** <img> for a prescription image value (Supabase reference, link, or base64). */
const PrescriptionImg = forwardRef<HTMLImageElement, Props>(({ value, ...rest }, ref) => {
  const [src, setSrc] = useState<string>(() => cachedImageSrc(value || ''));
  useEffect(() => {
    let alive = true;
    const quick = cachedImageSrc(value || '');
    setSrc(quick);
    if (!quick && value) {
      resolveImageSrc(value).then((url) => {
        if (alive) setSrc(url);
      });
    }
    return () => {
      alive = false;
    };
  }, [value]);
  if (!src) return null;
  return <img ref={ref} src={src} {...rest} />;
});

PrescriptionImg.displayName = 'PrescriptionImg';
export default PrescriptionImg;
