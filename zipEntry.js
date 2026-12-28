var Utils = require("./util"),
    Headers = require("./headers"),
    Constants = Utils.Constants,
    Methods = require("./methods");

module.exports = function (/** object */ options, /*Buffer*/ input) {
    var _centralHeader = new Headers.EntryHeader(),
        _entryName = Buffer.alloc(0),
        _comment = Buffer.alloc(0),
        _isDirectory = false,
        uncompressedData = null,
        _extra = Buffer.alloc(0),
        _extralocal = Buffer.alloc(0),
        _efs = true,
        aes = null, // how the data is encrypted, from the AES extra field
        unencrypted = null, // values from before the entry was encrypted for saving
        // stored in the DOS encoding instead of UTF-8
        isDosName = false,
        isDosComment = false;

    // assign options
    const opts = options;

    const decoder = typeof opts.decoder === "object" ? opts.decoder : Utils.decoder;
    _efs = decoder.hasOwnProperty("efs") ? decoder.efs : false;

    // Many tools write UTF-8 without marking it, so only text that cannot be UTF-8 is
    // read as DOS text. A custom decoder decides for itself.
    function isDosText(value) {
        return decoder === Utils.decoder && value instanceof Uint8Array && !_centralHeader.flags_efs && !decoder.isUTF8(value);
    }

    function decodeText(data, isDos) {
        return isDos ? decoder.decodeCP437(data) : decoder.decode(data);
    }

    const badCRC = () => Utils.Errors.BAD_CRC(`"${decodeText(_entryName, isDosName)}"`);

    function getCompressedDataFromZip() {
        //if (!input || !Buffer.isBuffer(input)) {
        if (!input || !(input instanceof Uint8Array)) {
            return Buffer.alloc(0);
        }
        _extralocal = _centralHeader.loadLocalHeaderFromBinary(input);
        const dataOffset = _centralHeader.realDataOffset;
        const dataEnd = dataOffset + _centralHeader.compressedSize;
        // The offsets and sizes come from attacker-controlled headers. Require the
        // declared compressed extent to be fully present rather than letting slice()
        // silently clamp to a short buffer (which only surfaces later as a CRC
        // failure). Fail loudly with a header error instead (GHSA-wwrv-q5gf-5843).
        if (dataOffset < 0 || dataEnd < dataOffset || dataEnd > input.length) {
            throw Utils.Errors.INVALID_LOC();
        }
        return input.slice(dataOffset, dataEnd);
    }

    function crc32OK(data) {
        // Version 2 of the AES format has no crc-32. The data was authenticated already, but
        // not the headers, which tell how to unpack it.
        if (isAes() && aes.version === 2) return data.length === _centralHeader.size;

        // When bit 3 (0x08) of the general-purpose flags is set, the crc-32 and
        // sizes were unknown when the local file header was written, so that
        // header carries placeholder zeros and the real values are repeated in a
        // data descriptor after the compressed data. adm-zip always parses the
        // central directory, whose header holds the authoritative crc-32 and
        // sizes, so we validate the payload against that value.
        //
        // Earlier versions instead located and parsed the trailing descriptor and
        // threw when it was absent or in an unexpected shape. Many valid archives
        // set the descriptor flag but write the real crc/sizes into the local and
        // central headers without emitting a descriptor (or write one we did not
        // recognise), so that strict handling rejected readable zips
        // (issues #533, #548, #554). Trusting the central-directory crc keeps the
        // integrity check while accepting those archives.
        const expectedCrc = _centralHeader.flags_desc || _centralHeader.localHeader.flags_desc ? _centralHeader.crc : _centralHeader.localHeader.crc;

        return Utils.crc32(data) === expectedCrc;
    }

    const isAes = () => _centralHeader.encrypted && _centralHeader.method === Constants.AES_ENCRYPT;

    // Encrypts compressed data for saving, if there is a password. Files that are encrypted
    // already stay as they are.
    function encrypt(/*Buffer*/ data) {
        const { encryption } = opts;
        if (!encryption || _isDirectory || _centralHeader.encrypted) return data;
        const { password, strength } = encryption;
        const { flags, method, version, crc, size, compressedSize } = _centralHeader;
        unencrypted = { header: { flags, method, version, crc, size, compressedSize }, extra: _extra, extraLocal: _extralocal };

        const result = strength ? Methods.Aes.encrypt(data, strength, password) : Methods.ZipCrypto.encrypt(data, _centralHeader, password);
        // without bit 3 the password is verified against the crc-32
        _centralHeader.flags = (flags | Constants.FLG_ENC) & ~Constants.FLG_DESC;
        _centralHeader.compressedSize = result.length;
        if (method === Constants.STORED) _centralHeader.size = data.length;
        if (strength) {
            // version 2 of the format: a crc-32 would reveal the content of short files
            const field = Buffer.from([0, 0, 7, 0, 2, 0, 0x41, 0x45, strength, 0, 0]);
            field.writeUInt16LE(Constants.ID_AES, 0);
            field.writeUInt16LE(method, 9);
            _extra = Buffer.concat([field, removeField(_extra, Constants.ID_AES)]);
            _extralocal = Buffer.concat([field, removeField(_extralocal, Constants.ID_AES)]);
            _centralHeader.method = Constants.AES_ENCRYPT;
            _centralHeader.crc = 0;
        }
        _centralHeader.version = Math.max(version, strength ? 51 : 20);
        return result;
    }

    // The archive reads its entries again after saving. This one still has the old data.
    function undoEncryption() {
        if (!unencrypted) return;
        Object.assign(_centralHeader, unencrypted.header);
        _extra = unencrypted.extra;
        _extralocal = unencrypted.extraLocal;
        _centralHeader.extraLength = _extra.length;
        unencrypted = null;
    }

    function getDecryptedData(/*String, Buffer*/ pass) {
        const data = getCompressedDataFromZip();
        const { size } = _centralHeader;
        if (!_centralHeader.encrypted || (!data.length && !(isAes() && size))) return data;
        if ((pass === undefined || pass === null) && opts.encryption) pass = opts.encryption.password;
        if ("string" !== typeof pass && !Buffer.isBuffer(pass)) {
            throw Utils.Errors.INVALID_PASS_PARAM();
        }
        if (!isAes()) return Methods.ZipCrypto.decrypt(data, _centralHeader, pass);
        if (!aes) throw Utils.Errors.UNKNOWN_ENCRYPTION();
        const content = Methods.Aes.decrypt(data, aes.strength, pass);
        // The headers are not authenticated, and option maxSize relies on the declared size.
        // Compressed content is compared after unpacking it.
        if (content.length !== size && (aes.method === Constants.STORED || !content.length)) throw Utils.Errors.DAMAGED_ENCRYPTION();
        return content;
    }

    function decompress(/*Boolean*/ async, /*Function*/ callback, /*String, Buffer*/ pass) {
        if (typeof callback === "undefined" && typeof async === "string") {
            pass = async;
            async = void 0;
        }
        if (_isDirectory) {
            if (async && callback) {
                callback(Buffer.alloc(0), Utils.Errors.DIRECTORY_CONTENT_ERROR()); //si added error.
            }
            return Buffer.alloc(0);
        }

        var compressedData;
        try {
            compressedData = getDecryptedData(pass);
        } catch (err) {
            // These synchronous parse/setup steps run before any callback fires.
            // In async mode a malformed local header (e.g. a bad LOC offset) would
            // otherwise throw out of getDataAsync and bypass the callback error
            // channel, crashing the caller. Route it through the callback instead.
            if (async && callback) {
                callback(Buffer.alloc(0), err);
                return Buffer.alloc(0);
            }
            throw err;
        }

        if (compressedData.length === 0) {
            // File is empty, nothing to decompress. Not inside of the try block: an error
            // thrown by the callback would call it again.
            if (async && callback) callback(compressedData);
            return compressedData;
        }

        var data;

        switch (isAes() ? aes.method : _centralHeader.method) {
            case Utils.Constants.STORED:
                // STORED entries are not compressed, so the uncompressed output is
                // exactly the bytes present in the archive. Allocate from the real
                // data length rather than the attacker-declared central-directory
                // size, otherwise a tiny archive can declare a huge size and force a
                // multi-gigabyte allocation before any validation (CVE-2026-39244).
                data = Buffer.alloc(compressedData.length);
                compressedData.copy(data);
                if (!crc32OK(data)) {
                    if (async && callback) {
                        callback(data, badCRC());
                        return data;
                    }
                    throw badCRC();
                } else {
                    //si added otherwise did not seem to return data.
                    if (async && callback) callback(data);
                    return data;
                }
            case Utils.Constants.DEFLATED:
                // Do not pre-allocate the declared uncompressed size. The inflater
                // grows its output buffer as zlib emits data and caps the total at
                // the declared size (maxOutputLength), so a bogus size can no longer
                // trigger an eager allocation before the data is read (CVE-2026-39244).
                var inflater = new Methods.Inflater(compressedData, _centralHeader.size);
                if (!async) {
                    data = inflater.inflate();
                    if (!crc32OK(data)) {
                        throw badCRC();
                    }
                    return data;
                } else {
                    inflater.inflateAsync(function (result, err) {
                        if (!callback) return;
                        if (err) {
                            // surface inflater/stream failures instead of validating
                            // the empty placeholder buffer against the CRC
                            callback(Buffer.alloc(0), err);
                        } else if (!crc32OK(result)) {
                            callback(result, badCRC()); //si added error
                        } else {
                            callback(result);
                        }
                    });
                }
                break;
            default:
                if (async && callback) {
                    callback(Buffer.alloc(0), Utils.Errors.UNKNOWN_METHOD());
                    return Buffer.alloc(0);
                }
                throw Utils.Errors.UNKNOWN_METHOD();
        }
    }

    function compress(/*Boolean*/ async, /*Function*/ callback) {
        undoEncryption();
        if ((!uncompressedData || !uncompressedData.length) && !_centralHeader.changed && Buffer.isBuffer(input)) {
            // no data set or the data wasn't changed to require recompression
            // read once: the callback moves the entry to its new offset, where a second
            // read would look for the local header in the wrong place
            const zipData = getCompressedDataFromZip();
            if (async && callback) callback(zipData);
            return zipData;
        }

        if (uncompressedData.length && !_isDirectory) {
            var compressedData;
            // Local file header
            switch (_centralHeader.method) {
                case Utils.Constants.STORED:
                    _centralHeader.compressedSize = _centralHeader.size;

                    compressedData = Buffer.alloc(uncompressedData.length);
                    uncompressedData.copy(compressedData);

                    if (async && callback) callback(compressedData);
                    return compressedData;
                default:
                case Utils.Constants.DEFLATED:
                    var deflater = new Methods.Deflater(uncompressedData);
                    if (!async) {
                        var deflated = deflater.deflate();
                        _centralHeader.compressedSize = deflated.length;
                        return deflated;
                    } else {
                        deflater.deflateAsync(function (data) {
                            compressedData = Buffer.alloc(data.length);
                            _centralHeader.compressedSize = data.length;
                            data.copy(compressedData);
                            callback && callback(compressedData);
                        });
                    }
                    deflater = null;
                    break;
            }
        } else if (async && callback) {
            callback(Buffer.alloc(0));
        } else {
            return Buffer.alloc(0);
        }
    }

    function readUInt64LE(buffer, offset) {
        return Utils.readBigUInt64LE(buffer, offset);
    }

    function parseExtra(data) {
        aes = null;
        try {
            var offset = 0;
            var signature, size, part;
            while (offset + 4 < data.length) {
                signature = data.readUInt16LE(offset);
                offset += 2;
                size = data.readUInt16LE(offset);
                offset += 2;
                part = data.slice(offset, offset + size);
                offset += size;
                if (Constants.ID_ZIP64 === signature) {
                    parseZip64ExtendedInformation(part);
                } else if (Constants.ID_AES === signature) {
                    parseAes(part);
                }
            }
        } catch (error) {
            throw Utils.Errors.EXTRA_FIELD_PARSE_ERROR();
        }
    }

    // version, "AE", strength of the key and the real compression method
    function parseAes(data) {
        if (data.length < 7) return;
        const version = data.readUInt16LE(0);
        const strength = data[4];
        if ((version !== 1 && version !== 2) || data.toString("latin1", 2, 4) !== "AE" || strength < 1 || strength > 3) return;
        aes = { version, strength, method: data.readUInt16LE(5) };
    }

    // Override header field values with values from the ZIP64 extra field. It only has the
    // values whose header field is 0xFFFFFFFF, always in this order, so the position of a
    // value depends on the ones before it (APPNOTE 4.5.3).
    function parseZip64ExtendedInformation(data) {
        let position = 0;
        for (const field of ["size", "compressedSize", "offset"]) {
            if (_centralHeader[field] !== Constants.EF_ZIP64_OR_32) continue;
            _centralHeader[field] = readUInt64LE(data, position);
            position += 8;
        }
        if (_centralHeader.diskNumStart === Constants.EF_ZIP64_OR_16 && data.length >= position + 4) {
            _centralHeader.diskNumStart = data.readUInt32LE(position);
        }
    }

    // Replaces the ZIP64 extra field: the one that was read has the values from before
    function updateZip64(/*Buffer*/ extra, /*Number[]*/ values) {
        if (!extra.length && !values.length) return extra;
        const parts = [];
        if (values.length) {
            const field = Buffer.alloc(4 + values.length * 8);
            field.writeUInt16LE(Constants.ID_ZIP64, 0);
            field.writeUInt16LE(values.length * 8, 2);
            values.forEach((value, i) => Utils.writeBigUInt64LE(field, value, 4 + i * 8));
            parts.push(field);
        }
        parts.push(removeField(extra, Constants.ID_ZIP64));
        return Buffer.concat(parts);
    }

    function removeField(/*Buffer*/ extra, /*Number*/ id) {
        const parts = [];
        let offset = 0;
        while (offset + 4 <= extra.length) {
            const end = offset + 4 + extra.readUInt16LE(offset + 2);
            if (extra.readUInt16LE(offset) !== id) parts.push(extra.slice(offset, end));
            offset = end;
        }
        parts.push(extra.slice(offset)); // padding
        return Buffer.concat(parts);
    }

    return {
        get entryName() {
            return decodeText(_entryName, isDosName);
        },
        get rawEntryName() {
            return _entryName;
        },
        set entryName(val) {
            _entryName = Utils.toBuffer(val, decoder.encode);
            isDosName = isDosText(val);
            // name and comment share the UTF-8 mark
            if (typeof val === "string" && isDosComment) this.comment = this.comment;
            var lastChar = _entryName[_entryName.length - 1];
            _isDirectory = lastChar === 47 || lastChar === 92;
            _centralHeader.fileNameLength = _entryName.length;
        },

        get efs() {
            if (isDosName || isDosComment) return false;
            if (typeof _efs === "function") {
                return _efs(this.entryName);
            } else {
                return _efs;
            }
        },

        get extra() {
            return _extra;
        },
        set extra(val) {
            _extra = val;
            _centralHeader.extraLength = val.length;
            parseExtra(val);
        },

        get comment() {
            return decodeText(_comment, isDosComment);
        },
        set comment(val) {
            const comment = Utils.toBuffer(val, decoder.encode);
            if (comment.length > 0xffff) throw Utils.Errors.COMMENT_TOO_LONG();
            _comment = comment;
            isDosComment = isDosText(val);
            if (typeof val === "string" && isDosName) this.entryName = this.entryName;
            _centralHeader.commentLength = _comment.length;
        },

        get name() {
            const n = this.entryName;
            // For directories the name is the last path segment; drop the trailing
            // separator first so "a/b/c/" yields "c" and not "" (issue #466).
            return _isDirectory
                ? n
                      .replace(/[/\\]$/, "")
                      .split("/")
                      .pop()
                : n.split("/").pop();
        },
        get isDirectory() {
            return _isDirectory;
        },

        getCompressedData: function () {
            return compress(false, null);
        },

        getCompressedDataAsync: function (/*Function*/ callback) {
            compress(true, callback);
        },

        encrypt,

        setData: function (value) {
            undoEncryption();
            uncompressedData = Utils.toBuffer(value, Utils.decoder.encode);
            // new content is only encrypted when the archive has a password
            if (!_isDirectory) _centralHeader.flags &= ~Utils.Constants.FLG_ENC;
            if (aes) {
                aes = null;
                _extra = removeField(_extra, Constants.ID_AES);
                _extralocal = removeField(_extralocal, Constants.ID_AES);
                _centralHeader.extraLength = _extra.length;
            }
            if (!_isDirectory && uncompressedData.length) {
                _centralHeader.size = uncompressedData.length;
                _centralHeader.method = Utils.Constants.DEFLATED;
                _centralHeader.crc = Utils.crc32(uncompressedData);
                _centralHeader.changed = true;
            } else {
                // folders and blank files should be stored
                _centralHeader.method = Utils.Constants.STORED;
                if (!_isDirectory) {
                    // drop the previous content
                    _centralHeader.size = 0;
                    _centralHeader.compressedSize = 0;
                    _centralHeader.crc = 0;
                    _centralHeader.changed = true;
                }
            }
        },

        getData: function (pass) {
            undoEncryption();
            if (_centralHeader.changed) {
                return uncompressedData;
            } else {
                return decompress(false, null, pass);
            }
        },

        getDataAsync: function (/*Function*/ callback, pass) {
            undoEncryption();
            if (_centralHeader.changed) {
                callback(uncompressedData);
            } else {
                decompress(true, callback, pass);
            }
        },

        set attr(attr) {
            _centralHeader.attr = attr;
        },
        get attr() {
            return _centralHeader.attr;
        },

        set header(/*Buffer*/ data) {
            _centralHeader.loadFromBinary(data);
        },

        get header() {
            return _centralHeader;
        },

        packCentralHeader: function () {
            _centralHeader.flags_efs = this.efs;
            _extra = updateZip64(_extra, _centralHeader.zip64Values);
            _centralHeader.extraLength = _extra.length;
            // 1. create header (buffer)
            var header = _centralHeader.centralHeaderToBinary();
            var addpos = Utils.Constants.CENHDR;
            // 2. add file name
            _entryName.copy(header, addpos);
            addpos += _entryName.length;
            // 3. add extra data
            _extra.copy(header, addpos);
            addpos += _centralHeader.extraLength;
            // 4. add file comment
            _comment.copy(header, addpos);
            return header;
        },

        packLocalHeader: function () {
            let addpos = 0;
            _centralHeader.flags_efs = this.efs;
            _extralocal = updateZip64(_extralocal, _centralHeader.zip64LocalValues);
            _centralHeader.extraLocalLength = _extralocal.length;
            // 1. construct local header Buffer
            const localHeaderBuf = _centralHeader.localHeaderToBinary();
            // 2. localHeader - crate header buffer
            const localHeader = Buffer.alloc(localHeaderBuf.length + _entryName.length + _centralHeader.extraLocalLength);
            // 2.1 add localheader
            localHeaderBuf.copy(localHeader, addpos);
            addpos += localHeaderBuf.length;
            // 2.2 add file name
            _entryName.copy(localHeader, addpos);
            addpos += _entryName.length;
            // 2.3 add extra field
            _extralocal.copy(localHeader, addpos);

            return localHeader;
        },

        toJSON: function () {
            const bytes = function (nr) {
                return "<" + ((nr && nr.length + " bytes buffer") || "null") + ">";
            };

            return {
                entryName: this.entryName,
                name: this.name,
                comment: this.comment,
                isDirectory: this.isDirectory,
                header: _centralHeader.toJSON(),
                compressedData: bytes(input),
                data: bytes(uncompressedData)
            };
        },

        toString: function () {
            return JSON.stringify(this.toJSON(), null, "\t");
        }
    };
};
