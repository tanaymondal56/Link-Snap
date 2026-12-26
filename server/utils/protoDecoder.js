/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * LIGHTWEIGHT ZERO-DEPENDENCY PROTOBUF (PROTO3) DECODER FOR SAFE BROWSING v5
 * ═══════════════════════════════════════════════════════════════════════════════
 * Decodes the binary Protocol Buffer response from Google Safe Browsing v5
 * (google.security.safebrowsing.v5.SearchHashesResponse) without external npm packages.
 *
 * Wire format tags handled:
 * - Varint (wire type 0)
 * - Length-delimited (wire type 2)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import logger from './logger.js';

// ThreatType Enum Mapping for Safe Browsing v5
export const THREAT_TYPES = {
    0: 'THREAT_TYPE_UNSPECIFIED',
    1: 'MALWARE',
    2: 'SOCIAL_ENGINEERING',
    3: 'UNWANTED_SOFTWARE',
    4: 'POTENTIALLY_HARMFUL_APPLICATION',
};

/**
 * Decodes an unsigned 64-bit protobuf varint using BigInt (avoids 32-bit JS bitwise signed overflow).
 *
 * @param {Buffer|Uint8Array} buf - Protobuf binary buffer
 * @param {number} offset - Starting offset
 * @returns {{ value: number, valueBigInt: bigint, newOffset: number }}
 */
export const readVarint = (buf, offset) => {
    if (offset < 0 || offset >= buf.length) {
        throw new Error('Protobuf varint offset out of bounds');
    }

    let result = 0n;
    let shift = 0n;
    let pos = offset;

    while (pos < buf.length) {
        const byte = buf[pos++];
        if (shift === 63n && (byte & 0x7f) > 1) {
            throw new Error('Protobuf varint exceeds 64-bit bounds');
        }
        result |= BigInt(byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) {
            const num = result <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(result) : Number.MAX_SAFE_INTEGER;
            return { value: num, valueBigInt: result, newOffset: pos };
        }
        shift += 7n;
        if (shift >= 64n) {
            throw new Error('Protobuf varint exceeds 64-bit bounds');
        }
    }

    throw new Error('Unexpected end of buffer while reading varint');
};

/**
 * Safely reads a length-delimited field slice with strict non-negative & bounds checks.
 */
const readLengthDelimited = (buf, offset) => {
    const { valueBigInt: lenBig, newOffset: lenOffset } = readVarint(buf, offset);
    if (lenBig < 0n || lenBig > BigInt(buf.length - lenOffset)) {
        throw new Error('Protobuf length-delimited field exceeds buffer bounds');
    }
    const len = Number(lenBig);
    return {
        content: buf.subarray(lenOffset, lenOffset + len),
        newOffset: lenOffset + len,
    };
};

/**
 * Safely skips an unknown field for wire types 0, 1 (64-bit), 2 (len-delimited), and 5 (32-bit).
 */
const skipWireField = (buf, offset, wireType) => {
    if (wireType === 0) {
        return readVarint(buf, offset).newOffset;
    }
    if (wireType === 1) {
        if (offset + 8 > buf.length) throw new Error('Protobuf 64-bit fixed field exceeds buffer bounds');
        return offset + 8;
    }
    if (wireType === 2) {
        return readLengthDelimited(buf, offset).newOffset;
    }
    if (wireType === 5) {
        if (offset + 4 > buf.length) throw new Error('Protobuf 32-bit fixed field exceeds buffer bounds');
        return offset + 4;
    }
    throw new Error(`Unsupported protobuf wire type: ${wireType}`);
};

/**
 * Decodes a FullHashDetail message from a length-delimited buffer slice.
 *
 * @param {Buffer|Uint8Array} buf - FullHashDetail buffer
 * @returns {{ threatType: string }}
 */
const decodeFullHashDetail = (buf) => {
    let offset = 0;
    let threatType = 'THREAT_TYPE_UNSPECIFIED';

    while (offset < buf.length) {
        const { valueBigInt: tag, newOffset: tagOffset } = readVarint(buf, offset);
        offset = tagOffset;
        const fieldNumber = Number(tag >> 3n);
        const wireType = Number(tag & 7n);

        if (wireType === 0) { // Varint
            const { value, newOffset: valOffset } = readVarint(buf, offset);
            offset = valOffset;
            if (fieldNumber === 1) { // threat_type
                threatType = THREAT_TYPES[value] || 'THREAT_TYPE_UNSPECIFIED';
            }
        } else {
            offset = skipWireField(buf, offset, wireType);
        }
    }

    return { threatType };
};

/**
 * Decodes a FullHash message from a length-delimited buffer slice.
 *
 * @param {Buffer|Uint8Array} buf - FullHash buffer
 * @returns {{ hash: Buffer, hashHex: string, threatTypes: string[] }}
 */
const decodeFullHash = (buf) => {
    let offset = 0;
    let hash = null;
    const threatTypes = [];

    while (offset < buf.length) {
        const { valueBigInt: tag, newOffset: tagOffset } = readVarint(buf, offset);
        offset = tagOffset;
        const fieldNumber = Number(tag >> 3n);
        const wireType = Number(tag & 7n);

        if (wireType === 2) { // Length-delimited
            const { content, newOffset } = readLengthDelimited(buf, offset);
            offset = newOffset;

            if (fieldNumber === 1) {
                // full_hash (32-byte SHA-256)
                hash = Buffer.from(content);
            } else if (fieldNumber === 2) {
                // full_hash_details
                const detail = decodeFullHashDetail(content);
                if (detail.threatType && detail.threatType !== 'THREAT_TYPE_UNSPECIFIED') {
                    threatTypes.push(detail.threatType);
                }
            }
        } else {
            offset = skipWireField(buf, offset, wireType);
        }
    }

    return {
        hash,
        hashHex: hash ? hash.toString('hex') : '',
        threatTypes: Array.from(new Set(threatTypes)),
    };
};

/**
 * Decodes a google.protobuf.Duration message from a buffer slice.
 *
 * @param {Buffer|Uint8Array} buf - Duration buffer
 * @returns {number} Cache duration in seconds
 */
const decodeDuration = (buf) => {
    let offset = 0;
    let seconds = 300; // Default 5 minutes

    while (offset < buf.length) {
        const { valueBigInt: tag, newOffset: tagOffset } = readVarint(buf, offset);
        offset = tagOffset;
        const fieldNumber = Number(tag >> 3n);
        const wireType = Number(tag & 7n);

        if (wireType === 0) { // Varint
            const { value, newOffset: valOffset } = readVarint(buf, offset);
            offset = valOffset;
            if (fieldNumber === 1) {
                seconds = value;
            }
        } else {
            offset = skipWireField(buf, offset, wireType);
        }
    }

    return seconds;
};

/**
 * Decodes a complete SearchHashesResponse binary Protocol Buffer payload.
 *
 * @param {Buffer|ArrayBuffer|Uint8Array} rawData - Binary response from Google Safe Browsing v5
 * @returns {{
 *   fullHashes: Array<{ hash: Buffer, hashHex: string, threatTypes: string[] }>,
 *   cacheDurationSeconds: number
 * }}
 */
export const decodeSearchHashesResponse = (rawData) => {
    if (!rawData) {
        return { fullHashes: [], cacheDurationSeconds: 300 };
    }

    const buf = Buffer.isBuffer(rawData) ? rawData : Buffer.from(rawData);
    let offset = 0;
    const fullHashes = [];
    let cacheDurationSeconds = 300; // Default 5 minutes

    try {
        while (offset < buf.length) {
            const { valueBigInt: tag, newOffset: tagOffset } = readVarint(buf, offset);
            offset = tagOffset;
            const fieldNumber = Number(tag >> 3n);
            const wireType = Number(tag & 7n);

            if (wireType === 2) { // Length-delimited
                const { content, newOffset } = readLengthDelimited(buf, offset);
                offset = newOffset;

                if (fieldNumber === 1) {
                    // full_hashes (repeated FullHash)
                    const parsed = decodeFullHash(content);
                    if (parsed.hash) {
                        fullHashes.push(parsed);
                    }
                } else if (fieldNumber === 2) {
                    // cache_duration (google.protobuf.Duration)
                    cacheDurationSeconds = decodeDuration(content);
                }
            } else {
                offset = skipWireField(buf, offset, wireType);
            }
        }
    } catch (err) {
        // Return whatever partial data was decoded or fallback safely without hanging
        logger.warn(`[SafeBrowsingProto] Warning during protobuf parsing: ${err.message}`);
    }

    return {
        fullHashes,
        cacheDurationSeconds: Math.min(Math.max(cacheDurationSeconds, 60), 86400),
    };
};

export default {
    decodeSearchHashesResponse,
    readVarint,
    THREAT_TYPES,
};
