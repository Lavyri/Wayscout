// Minimal Mapbox Vector Tile (protobuf) decoder: just enough to read line features of one layer.
// MapLibre has its own decoder but does not expose it, and pulling in a library for ~100 lines is not worth it.
// Spec: https://github.com/mapbox/vector-tile-spec/tree/master/2.1

class Reader {
    constructor(bytes) {
        this.bytes = bytes;
        this.pos = 0;
    }

    varint() {
        let result = 0;
        let shift = 1;
        for (;;) {
            if (this.pos >= this.bytes.length) {
                throw new Error("Truncated vector tile.");
            }
            const b = this.bytes[this.pos++];
            result += (b & 0x7f) * shift;
            if (b < 0x80) {
                return result;
            }
            shift *= 128;
        }
    }

    // Returns [field number, wire type], or null at the end.
    tag() {
        if (this.pos >= this.bytes.length) {
            return null;
        }
        const tag = this.varint();
        return [Math.floor(tag / 8), tag & 7];
    }

    bytesField() {
        const length = this.varint();
        const start = this.pos;
        this.pos += length;
        if (this.pos > this.bytes.length) {
            throw new Error("Truncated vector tile.");
        }
        return this.bytes.subarray(start, this.pos);
    }

    skip(wireType) {
        switch (wireType) {
            case 0: this.varint(); break;
            case 1: this.pos += 8; break;
            case 2: this.bytesField(); break;
            case 5: this.pos += 4; break;
            default: throw new Error(`Unsupported wire type ${wireType}.`);
        }
    }

    packedVarints() {
        const length = this.varint(); // read first: it moves pos
        const end = this.pos + length;
        const values = [];
        while (this.pos < end) {
            values.push(this.varint());
        }
        return values;
    }
}

const textDecoder = new TextDecoder();

function decodeValue(bytes) {
    const reader = new Reader(bytes);
    let tag;
    let value = null;
    while ((tag = reader.tag())) {
        const [field, wireType] = tag;
        if (field === 1) value = textDecoder.decode(reader.bytesField());
        else if (field === 2) { value = new DataView(bytes.buffer, bytes.byteOffset + reader.pos, 4).getFloat32(0, true); reader.pos += 4; }
        else if (field === 3) { value = new DataView(bytes.buffer, bytes.byteOffset + reader.pos, 8).getFloat64(0, true); reader.pos += 8; }
        else if (field === 4 || field === 5) value = reader.varint();
        else if (field === 6) { const v = reader.varint(); value = v % 2 === 1 ? -(v + 1) / 2 : v / 2; }
        else if (field === 7) value = reader.varint() !== 0;
        else reader.skip(wireType);
    }
    return value;
}

/**
 * Line features of layer `layerName` in a tile, as { properties, lines } with lines in tile pixels
 * ([x0, y0, x1, y1, ...] per line, 0..extent), plus the layer's extent.
 */
export function decodeLayer(bytes, layerName) {
    const tile = new Reader(bytes);
    let tag;
    while ((tag = tile.tag())) {
        const [field, wireType] = tag;
        if (field !== 3 || wireType !== 2) {
            tile.skip(wireType);
            continue;
        }
        const layerBytes = tile.bytesField();
        const layer = decodeLayerMessage(layerBytes, layerName);
        if (layer) {
            return layer;
        }
    }
    return { extent: 4096, features: [] };
}

function decodeLayerMessage(bytes, layerName) {
    const reader = new Reader(bytes);
    let name = null;
    let extent = 4096;
    const keys = [];
    const values = [];
    const rawFeatures = [];
    let tag;
    while ((tag = reader.tag())) {
        const [field, wireType] = tag;
        if (field === 1) name = textDecoder.decode(reader.bytesField());
        else if (field === 2) rawFeatures.push(reader.bytesField());
        else if (field === 3) keys.push(textDecoder.decode(reader.bytesField()));
        else if (field === 4) values.push(decodeValue(reader.bytesField()));
        else if (field === 5) extent = reader.varint();
        else reader.skip(wireType);
    }
    if (name !== layerName) {
        return null;
    }

    const features = [];
    for (const featureBytes of rawFeatures) {
        const feature = decodeFeature(featureBytes, keys, values);
        if (feature) {
            features.push(feature);
        }
    }
    return { extent, features };
}

const LINESTRING = 2;

function decodeFeature(bytes, keys, values) {
    const reader = new Reader(bytes);
    let tags = [];
    let type = 0;
    let geometry = [];
    let tag;
    while ((tag = reader.tag())) {
        const [field, wireType] = tag;
        if (field === 2 && wireType === 2) tags = reader.packedVarints();
        else if (field === 3) type = reader.varint();
        else if (field === 4 && wireType === 2) geometry = reader.packedVarints();
        else reader.skip(wireType);
    }
    if (type !== LINESTRING) {
        return null;
    }

    const properties = {};
    for (let i = 0; i + 1 < tags.length; i += 2) {
        properties[keys[tags[i]]] = values[tags[i + 1]];
    }
    return { properties, lines: decodeLines(geometry) };
}

const zigzag = n => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

function decodeLines(commands) {
    const lines = [];
    let line = null;
    let x = 0;
    let y = 0;
    for (let i = 0; i < commands.length;) {
        const command = commands[i] & 7;
        const count = Math.floor(commands[i] / 8);
        i++;
        if (command === 1 || command === 2) {
            for (let c = 0; c < count && i + 1 < commands.length; c++) {
                x += zigzag(commands[i++]);
                y += zigzag(commands[i++]);
                if (command === 1) {
                    line = [];
                    lines.push(line);
                }
                line?.push(x, y);
            }
        }
        // ClosePath (7) has no parameters and does not occur in lines.
    }
    return lines.filter(l => l.length >= 4);
}
