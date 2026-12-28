// Upper half of the DOS code page 437, the encoding of names that are not marked as UTF-8
const CP437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" + "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

module.exports = {
    efs: true,
    encode: (data) => Buffer.from(data, "utf8"),
    decode: (data) => data.toString("utf8"),
    isUTF8: (data) => {
        const text = data.toString("utf8");
        // invalid bytes are replaced by U+FFFD, which can also be in a valid text
        return !text.includes("\ufffd") || Buffer.from(text, "utf8").equals(data);
    },
    decodeCP437: (data) => {
        let text = "";
        for (const byte of data) text += byte < 0x80 ? String.fromCharCode(byte) : CP437[byte - 0x80];
        return text;
    }
};
