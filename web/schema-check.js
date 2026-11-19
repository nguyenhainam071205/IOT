// Kiểm tra dữ liệu theo JSON Schema, viết tay cho khỏi cần npm install. Chỉ hỗ trợ các từ khoá mà schemas/*.json dùng:
// type (một kiểu hoặc mảng kiểu), enum, const, anyOf, $ref nội bộ (#/$defs/...), properties, required,
// additionalProperties: false, items, minimum, maximum, pattern.
// Trả về mảng lỗi dạng "$.duong.dan: mô tả"; mảng rỗng là hợp lệ.
const fs = require('fs');
const path = require('path');

const isType = (t, v) => t === 'null' ? v === null
  : t === 'integer' ? Number.isInteger(v)
  : t === 'number' ? typeof v === 'number' && isFinite(v)
  : t === 'array' ? Array.isArray(v)
  : t === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v)
  : typeof v === t;

function check(schema, value, root = schema, at = '$', errs = []) {
  if (schema.$ref) {
    const m = schema.$ref.match(/^#\/\$defs\/(.+)$/);
    if (!m || !root.$defs || !root.$defs[m[1]]) { errs.push(`${at}: không tìm thấy ${schema.$ref}`); return errs; }
    check(root.$defs[m[1]], value, root, at, errs);
  }
  if (schema.anyOf && !schema.anyOf.some(s => check(s, value, root, at, []).length === 0)) {
    errs.push(`${at}: không khớp kiểu nào trong anyOf`);
    return errs;
  }
  if (schema.type) {
    const types = [].concat(schema.type);
    if (!types.some(t => isType(t, value))) { errs.push(`${at}: cần kiểu ${types.join(' | ')}, nhận ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`); return errs; }
  }
  if (schema.const !== undefined && value !== schema.const) errs.push(`${at}: phải bằng ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${at}: phải là một trong ${schema.enum.join(', ')}, nhận ${JSON.stringify(value)}`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${at}: nhỏ hơn ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${at}: lớn hơn ${schema.maximum}`);
  }
  if (typeof value === 'string' && schema.pattern && !new RegExp(schema.pattern).test(value)) errs.push(`${at}: không đúng dạng ${schema.pattern}`);
  if (isType('object', value)) {
    for (const k of schema.required || []) if (!(k in value)) errs.push(`${at}: thiếu trường ${k}`);
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) check(props[k], v, root, `${at}.${k}`, errs);
      else if (schema.additionalProperties === false) errs.push(`${at}: trường lạ ${k}`);
    }
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => check(schema.items, v, root, `${at}[${i}]`, errs));
  return errs;
}

const loadSchema = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'schemas', name), 'utf8'));

// Bản gửi cho nhà cung cấp AI: bỏ các khoá chỉ dùng làm tài liệu, một số API từ chối chúng
function forProvider(schema) {
  const { $schema, $id, title, ...rest } = schema;
  return rest;
}

module.exports = { check, loadSchema, forProvider };
