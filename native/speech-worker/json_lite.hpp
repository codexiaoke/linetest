#pragma once

#include <cmath>
#include <cstdio>
#include <map>
#include <stdexcept>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace json {
using std::string;
using std::string_view;

struct Value;
using Object = std::map<string, Value>;
using Array = std::vector<Value>;

// 只在协议边界持有 JSON。数字经语法和有限值校验，输出的时间均为整数毫秒。
struct Value {
  std::variant<std::nullptr_t, bool, double, string, Array, Object> data;
  Value() : data(nullptr) {}
  Value(bool v) : data(v) {}
  Value(int v) : data(double(v)) {}
  Value(double v) : data(v) {}
  Value(const char* v) : data(string(v)) {}
  Value(string v) : data(std::move(v)) {}
  Value(Object v) : data(std::move(v)) {}
  Value(Array v) : data(std::move(v)) {}

  template <class T>
  const T& as() const {
    auto p = std::get_if<T>(&data);
    if (!p) throw std::invalid_argument("wrong field type");
    return *p;
  }
};

inline void check(bool ok) {
  if (!ok) throw std::invalid_argument("invalid JSON");
}

// 同时检查原始 UTF-8 与转义后的码点，拒绝过长编码、孤立代理项和截断的多字节字符。
inline size_t utf8Width(string_view s, size_t i) {
  unsigned char c = s[i];
  if (c < 0x80) return 1;
  check(c >= 0xc2 && c <= 0xf4);
  size_t n = c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4;
  check(i + n <= s.size());
  for (size_t j = 1; j < n; ++j) check((s[i + j] & 0xc0) == 0x80);
  unsigned char b = s[i + 1];
  check(!(c == 0xe0 && b < 0xa0) && !(c == 0xed && b >= 0xa0));
  check(!(c == 0xf0 && b < 0x90) && !(c == 0xf4 && b >= 0x90));
  return n;
}

inline void appendCodepoint(string& out, unsigned cp) {
  if (cp < 0x80) {
    out += char(cp);
    return;
  }
  if (cp >= 0x10000) {
    out += char(0xf0 | (cp >> 18));
    out += char(0x80 | ((cp >> 12) & 63));
  } else if (cp >= 0x800) {
    out += char(0xe0 | (cp >> 12));
  } else {
    out += char(0xc0 | (cp >> 6));
  }
  if (cp >= 0x800) out += char(0x80 | ((cp >> 6) & 63));
  out += char(0x80 | (cp & 63));
}

// 严格限制一行一个值。深度上限保护常驻进程，重复键不能覆盖已解析的路径或操作。
class Reader {
 public:
  explicit Reader(string_view line) : s(line) {}
  Value parse() {
    auto result = value(0);
    space();
    check(pos == s.size());
    return result;
  }

 private:
  string_view s;
  size_t pos = 0;
  char peek() const { return pos == s.size() ? '\0' : s[pos]; }
  void space() {
    while (peek() == ' ' || peek() == '\t' || peek() == '\r' || peek() == '\n') ++pos;
  }
  bool take(char c) {
    if (peek() != c) return false;
    ++pos;
    return true;
  }

  unsigned hex4() {
    unsigned code = 0;
    for (int i = 0; i < 4; ++i) {
      char c = peek();
      size_t digit = string_view("0123456789abcdefABCDEF").find(c);
      check(digit != string_view::npos);
      code = code * 16 + unsigned(digit < 16 ? digit : digit - 6);
      ++pos;
    }
    return code;
  }

  void escape(string& out) {
    if (!take('u')) {
      size_t i = string_view("\"\\/bfnrt").find(peek());
      check(i != string_view::npos);
      out += "\"\\/\b\f\n\r\t"[i];
      ++pos;
      return;
    }
    unsigned cp = hex4();
    if (cp >= 0xd800 && cp <= 0xdbff) {
      check(take('\\') && take('u'));
      unsigned low = hex4();
      check(low >= 0xdc00 && low <= 0xdfff);
      cp = 0x10000 + (cp - 0xd800) * 1024 + low - 0xdc00;
    }
    check(cp < 0xd800 || cp > 0xdfff);
    appendCodepoint(out, cp);
  }

  string quoted() {
    check(take('"'));
    string out;
    while (!take('"')) {
      check(static_cast<unsigned char>(peek()) >= 32);
      if (take('\\')) {
        escape(out);
      } else {
        size_t n = utf8Width(s, pos);
        out.append(s.substr(pos, n));
        pos += n;
      }
    }
    return out;
  }

  void digits() {
    size_t begin = pos;
    while (peek() >= '0' && peek() <= '9') ++pos;
    check(pos > begin);
  }

  double number() {
    size_t begin = pos;
    take('-');
    if (!take('0')) digits();
    if (take('.')) digits();
    if (take('e') || take('E')) {
      if (!take('+')) take('-');
      digits();
    }
    double result = std::stod(string(s.substr(begin, pos - begin)));
    check(std::isfinite(result));
    return result;
  }

  Value value(int depth) {
    check(depth <= 64);
    space();
    if (take('{')) {
      Object obj;
      space();
      if (take('}')) return obj;
      do {
        space();
        auto key = quoted();
        space();
        check(take(':'));
        check(obj.emplace(std::move(key), value(depth + 1)).second);
        space();
      } while (take(','));
      check(take('}'));
      return obj;
    }
    if (take('[')) {
      Array arr;
      space();
      if (take(']')) return arr;
      do {
        arr.push_back(value(depth + 1));
        space();
      } while (take(','));
      check(take(']'));
      return arr;
    }
    if (peek() == '"') return quoted();
    if (s.substr(pos, 4) == "null") {
      pos += 4;
      return {};
    }
    if (s.substr(pos, 4) == "true") {
      pos += 4;
      return true;
    }
    if (s.substr(pos, 5) == "false") {
      pos += 5;
      return false;
    }
    return number();
  }
};

// 所有输出（含 id、错误、模型文本及文件名）共用转义，控制字符不能插入第二行响应。
inline string quote(string_view s) {
  constexpr char hex[] = "0123456789abcdef";
  string out = "\"";
  for (size_t i = 0; i < s.size();) {
    unsigned char c = s[i];
    if (c < 32) {
      out += "\\u00";
      out += hex[c >> 4];
      out += hex[c & 15];
      ++i;
    } else {
      if (c == '"' || c == '\\') out += '\\';
      size_t n = utf8Width(s, i);
      out.append(s.substr(i, n));
      i += n;
    }
  }
  return out + '"';
}

inline string dump(const Value& v) {
  if (auto p = std::get_if<string>(&v.data)) return quote(*p);
  if (auto p = std::get_if<bool>(&v.data)) return *p ? "true" : "false";
  if (auto p = std::get_if<double>(&v.data)) {
    check(std::isfinite(*p));
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.17g", *p);
    return buf;
  }
  if (auto p = std::get_if<Array>(&v.data)) {
    string out = "[";
    for (const auto& item : *p) {
      if (out.size() > 1) out += ',';
      out += dump(item);
    }
    return out + ']';
  }
  if (auto p = std::get_if<Object>(&v.data)) {
    string out = "{";
    for (const auto& [key, item] : *p) {
      if (out.size() > 1) out += ',';
      out += quote(key) + ':' + dump(item);
    }
    return out + '}';
  }
  return "null";
}
}  // namespace json
