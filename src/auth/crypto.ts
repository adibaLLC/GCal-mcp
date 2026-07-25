import crypto from 'crypto';

/**
 * Decrypts an AES-256-CBC encrypted string.
 * @param cipherText Format: hex(iv):hex(encryptedData)
 * @returns Decrypted string
 */
export function decryptToken(cipherText: string): string {
  if (!cipherText) return '';
  
  const encryptionKey = process.env.MASTER_ENCRYPTION_KEY;
  if (!encryptionKey) {
    throw new Error('MASTER_ENCRYPTION_KEY environment variable is missing.');
  }

  let key = Buffer.from(encryptionKey, 'utf-8');
  
  // Support 64-character hex strings commonly used for 32-byte keys
  if (key.length === 64 && /^[0-9a-fA-F]+$/.test(encryptionKey)) {
    key = Buffer.from(encryptionKey, 'hex');
  }
  // Support 44-character base64 strings commonly used for 32-byte keys
  else if (encryptionKey.length === 44 && encryptionKey.endsWith('=')) {
    const b64Buf = Buffer.from(encryptionKey, 'base64');
    if (b64Buf.length === 32) {
      key = b64Buf;
    }
  }

  // Ensure key is exactly 32 bytes (256 bits)
  if (key.length !== 32) {
    throw new Error(`MASTER_ENCRYPTION_KEY must be exactly 32 bytes long. Received length: ${key.length} bytes (string length: ${encryptionKey.length}). Please check for quotes or trailing spaces.`);
  }

  const parts = cipherText.split(':');
  if (parts.length < 2) {
    throw new Error('Invalid cipherText format. Expected iv:encryptedData');
  }

  const iv = Buffer.from(parts[0], 'base64');
  const encryptedText = Buffer.from(parts[1], 'base64');

  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  
  let decrypted = decipher.update(encryptedText);
  decrypted = Buffer.concat([decrypted, decipher.final()]);

  return decrypted.toString('utf-8');
}
