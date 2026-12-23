import { createHash } from "node:crypto";

import { Jimp } from "jimp";

import { assertSafeImageDimensions } from "./image-header-guard.js";

export type PhotoStandardizationPolicy = {
  readonly policyVersion: string;
  readonly maxLongestSide: number;
  readonly jpegQuality: number;
  readonly watermark: false;
};

export const AUCTION_PHOTO_POLICY: PhotoStandardizationPolicy = {
  policyVersion: "auction-photo-1600-v1",
  maxLongestSide: 1600,
  jpegQuality: 80,
  watermark: false,
};

export async function decodeAndValidateImage(source: Buffer) {
  assertSafeImageDimensions(source);
  let image: Awaited<ReturnType<typeof Jimp.read>>;
  try {
    image = await Jimp.read(source);
  } catch {
    throw new Error("invalid_image_content");
  }
  if (!Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) || image.width < 1 || image.height < 1) {
    throw new Error("invalid_image_dimensions");
  }
  return image;
}

export async function standardizePhoto(
  source: Buffer,
  policy: PhotoStandardizationPolicy = AUCTION_PHOTO_POLICY,
): Promise<{ bytes: Buffer; sha256: string; width: number; height: number }> {
  const image = await decodeAndValidateImage(source);
  const longestSide = Math.max(image.width, image.height);
  if (longestSide > policy.maxLongestSide) {
    const scale = policy.maxLongestSide / longestSide;
    image.resize({ w: Math.max(1, Math.round(image.width * scale)), h: Math.max(1, Math.round(image.height * scale)) });
  }
  const bytes = await image.getBuffer("image/jpeg", { quality: policy.jpegQuality });
  return {
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    width: image.width,
    height: image.height,
  };
}
