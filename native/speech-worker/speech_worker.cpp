#include "json_lite.hpp"
#include "sherpa-onnx/c-api/c-api.h"

#include <algorithm>
#include <filesystem>
#include <functional>
#include <iostream>
#include <memory>

namespace {
using json::Array;
using json::Object;
using json::Value;
using std::string;
namespace fs = std::filesystem;

struct Failure {
  const char* code;
  string message;
};

void require(bool ok, const string& message) {
  if (!ok) throw Failure{"invalid_request", message};
}

string field(const Object& obj, const string& key, const char* fallback = nullptr) {
  auto it = obj.find(key);
  if (it == obj.end() && fallback) return fallback;
  require(it != obj.end(), "missing " + key);
  const auto& s = it->second.as<string>();
  require(s.find('\0') == string::npos && (fallback || !s.empty()), "invalid " + key);
  return s;
}

double number(const Object& obj, const string& key, double fallback) {
  return obj.count(key) ? obj.at(key).as<double>() : fallback;
}

int integer(const Object& obj, const string& key, int fallback, int max) {
  double n = number(obj, key, fallback);
  require(n >= 0 && n <= max && n == std::floor(n), "invalid " + key);
  return int(n);
}

// C API 返回的快照、音频和句柄必须由对应的释放函数回收，包括中途失败和 EOF。
template <auto destroy>
struct Release {
  template <typename T>
  void operator()(const T* p) const {
    destroy(p);
  }
};
template <typename T, auto destroy>
using Handle = std::unique_ptr<const T, Release<destroy>>;

template <auto destroy, typename T>
Handle<T, destroy> checked(const T* p, const char* code) {
  if (!p) throw Failure{code, "speech runtime operation failed"};
  return Handle<T, destroy>(p);
}

// 主进程负责路径授权。缓存只比较实际参数，排除请求 id 和操作名，且不把本地路径回传给 ping。
struct Settings {
  string arch, model, tokens;
  int threads;
  string language, vad, punct, voices, lexicon, vocoder, encoder, decoder, dict, rules;

  Settings(const Object& obj, bool asr)
      : arch(field(obj, "architecture")),
        model(field(obj, "model", "")),
        tokens(field(obj, "tokens")),
        threads(integer(obj, "numThreads", 4, 128)) {
    require(threads > 0, "invalid numThreads");
    require(!model.empty() || (!asr && arch == "zipvoice"), "missing model");
    if (asr) {
      require(arch == "paraformer" || arch == "sensevoice", "invalid ASR architecture");
      language = field(obj, "language", "auto");
      require(language == "auto" || language == "zh" || language == "en", "invalid language");
      vad = field(obj, "vadModel", "");
      punct = field(obj, "punctModel", "");
      return;
    }
    require(arch == "kokoro" || arch == "matcha" || arch == "zipvoice" || arch == "vits",
            "invalid TTS architecture");
    require(!obj.count("dataDir") && !obj.count("data_dir"), "unsupported data directory");
    lexicon = field(obj, "lexicon", "");
    dict = field(obj, "dictDir", "");
    rules = field(obj, "ruleFsts", "");
    if (arch == "kokoro") voices = field(obj, "voices");
    if (arch == "matcha" || arch == "zipvoice") vocoder = field(obj, "vocoder");
    if (arch == "zipvoice") {
      encoder = field(obj, "encoder", model.c_str());
      require(!encoder.empty(), "missing encoder");
      decoder = field(obj, "decoder");
    }
  }

  string fingerprint() const {
    string key = std::to_string(threads);
    for (const auto* s : {&arch, &model, &tokens, &language, &vad, &punct, &voices, &lexicon,
                          &vocoder, &encoder, &decoder, &dict, &rules}) {
      key += '\0';
      key += *s;
    }
    return key;
  }
};

struct Cache {
  string fingerprint;
  string arch;

  Value key() const {
    if (arch.empty()) return {};
    return arch + "-" + std::to_string(std::hash<string>{}(fingerprint));
  }
};

// 替换前释放旧模型以限制内存峰值。只有整个模型组加载成功后才能发布新的缓存键。
template <class Engine>
void load(Engine& engine, const Settings& s) {
  auto fp = s.fingerprint();
  if (fp == engine.cache.fingerprint) return;
  engine = {};
  Engine next;
  next.create(s);
  next.cache = {std::move(fp), s.arch};
  engine = std::move(next);
}

using Wave = Handle<SherpaOnnxWave, SherpaOnnxFreeWave>;
Wave readAudio(const string& path) {
  std::error_code ec;
  Wave wave;
  if (!path.empty() && fs::is_regular_file(fs::u8path(path), ec))
    wave.reset(SherpaOnnxReadWave(path.c_str()));
  if (!wave || !wave->samples || wave->sample_rate <= 0 || wave->num_samples <= 0)
    throw Failure{"invalid_audio", "cannot read WAV"};
  return wave;
}

int64_t ms(int64_t samples, int rate) { return (samples * 1000 + rate / 2) / rate; }

// 时间戳相对解码片段。没有时间戳时保留文本和空词表，不能伪造逐词对齐。
Array timedWords(const SherpaOnnxOfflineRecognizerResult& r, int64_t start, int64_t end,
                 bool sensevoice) {
  Array words;
  if (!r.timestamps || !r.tokens_arr) return words;
  auto at = [&](double seconds) -> int64_t {
    if (!std::isfinite(seconds)) throw Failure{"decode_failed", "invalid timestamp"};
    return start + std::llround(std::clamp(seconds * 1000, 0.0, double(end - start)));
  };
  int64_t cursor = start, wordStart = start, wordEnd = start;
  string word;
  auto flush = [&] {
    if (word.empty()) return;
    words.emplace_back(Object{
        {"text", std::move(word)}, {"startMs", double(wordStart)}, {"endMs", double(wordEnd)}});
    word.clear();
  };
  for (int i = 0; i < r.count; ++i) {
    int64_t from = std::max(cursor, at(r.timestamps[i]));
    int64_t until = i + 1 < r.count ? at(r.timestamps[i + 1]) : end;
    if (r.durations && r.durations[i] > 0)
      until = std::min(until, at(r.timestamps[i] + r.durations[i]));
    cursor = std::max(from, until);
    string token = r.tokens_arr[i] ? r.tokens_arr[i] : "";
    // SenseVoice 英文词首带空格或 ▁，Paraformer 用 @@ 表示续接。中文保留模型原分词。
    if (token.compare(0, 3, "▁") == 0) token.replace(0, 3, " ");
    auto first = token.find_first_not_of(" \t\r\n");
    if (first != 0) flush();
    if (first == string::npos) continue;
    token.erase(0, first);
    bool continued = token.size() > 2 && token.compare(token.size() - 2, 2, "@@") == 0;
    if (continued) token.resize(token.size() - 2);
    bool latin =
        token.find_first_not_of(
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'-") == string::npos;
    if (!latin) flush();
    if (word.empty()) wordStart = from;
    word += token;
    wordEnd = cursor;
    if (!latin || (!sensevoice && !continued)) flush();
  }
  flush();
  return words;
}

struct Audio {
  const float* samples;
  int n, rate;
  int64_t offset;
};

struct Asr {
  Cache cache;
  Handle<SherpaOnnxOfflineRecognizer, SherpaOnnxDestroyOfflineRecognizer> recognizer;
  Handle<SherpaOnnxVoiceActivityDetector, SherpaOnnxDestroyVoiceActivityDetector> vad;
  Handle<SherpaOnnxOfflinePunctuation, SherpaOnnxDestroyOfflinePunctuation> punct;

  void create(const Settings& s) {
    SherpaOnnxOfflineRecognizerConfig config{};
    auto& m = config.model_config;
    m.tokens = s.tokens.c_str();
    m.num_threads = s.threads;
    if (s.arch == "paraformer")
      m.paraformer.model = s.model.c_str();
    else
      m.sense_voice = {s.model.c_str(), s.language.c_str(), 1};
    recognizer = checked<SherpaOnnxDestroyOfflineRecognizer>(
        SherpaOnnxCreateOfflineRecognizer(&config), "load_asr_failed");
    if (!s.vad.empty()) {
      SherpaOnnxVadModelConfig v{};
      v.sample_rate = 16000;
      v.num_threads = s.threads;
      v.silero_vad = {s.vad.c_str(), 0.5f, 0.5f, 0.25f, 512, 25};
      vad = checked<SherpaOnnxDestroyVoiceActivityDetector>(
          SherpaOnnxCreateVoiceActivityDetector(&v, 60), "load_vad_failed");
    }
    if (!s.punct.empty()) {
      SherpaOnnxOfflinePunctuationConfig p{};
      p.model.ct_transformer = s.punct.c_str();
      p.model.num_threads = s.threads;
      punct = checked<SherpaOnnxDestroyOfflinePunctuation>(SherpaOnnxCreateOfflinePunctuation(&p),
                                                           "load_punct_failed");
    }
  }

  void decode(const Audio& audio, int64_t duration, Array& segments) const {
    auto stream = checked<SherpaOnnxDestroyOfflineStream>(
        SherpaOnnxCreateOfflineStream(recognizer.get()), "decode_failed");
    SherpaOnnxAcceptWaveformOffline(stream.get(), audio.rate, audio.samples, audio.n);
    SherpaOnnxDecodeOfflineStream(recognizer.get(), stream.get());
    auto result = checked<SherpaOnnxDestroyOfflineRecognizerResult>(
        SherpaOnnxGetOfflineStreamResult(stream.get()), "decode_failed");
    if (!result->text || !*result->text) return;
    string text = result->text;
    if (punct) {
      auto restored = checked<SherpaOfflinePunctuationFreeText>(
          SherpaOfflinePunctuationAddPunct(punct.get(), text.c_str()), "punctuation_failed");
      text = restored.get();
    }
    auto start = ms(audio.offset, audio.rate);
    auto end = std::min(duration, ms(audio.offset + audio.n, audio.rate));
    if (end <= start) return;
    segments.emplace_back(
        Object{{"startMs", double(start)},
               {"endMs", double(end)},
               {"text", text},
               {"words", timedWords(*result, start, end, cache.arch == "sensevoice")}});
  }

  // Silero 固定使用 16 kHz。每次重置检测器以隔离请求，最后一次 flush 收回尾段。
  void detect(Audio audio, int64_t duration, Array& segments) const {
    Handle<SherpaOnnxResampleOut, SherpaOnnxLinearResamplerResampleFree> converted;
    if (audio.rate != 16000) {
      auto resampler = checked<SherpaOnnxDestroyLinearResampler>(
          SherpaOnnxCreateLinearResampler(audio.rate, 16000, 0, 0), "invalid_audio");
      converted = checked<SherpaOnnxLinearResamplerResampleFree>(
          SherpaOnnxLinearResamplerResample(resampler.get(), audio.samples, audio.n, 1),
          "invalid_audio");
      audio = {converted->samples, converted->n, 16000, 0};
    }
    auto* v = vad.get();
    SherpaOnnxVoiceActivityDetectorReset(v);
    for (int i = 0; i < audio.n;) {
      int n = std::min(512, audio.n - i);
      SherpaOnnxVoiceActivityDetectorAcceptWaveform(v, audio.samples + i, n);
      i += n;
      if (i == audio.n) SherpaOnnxVoiceActivityDetectorFlush(v);
      while (!SherpaOnnxVoiceActivityDetectorEmpty(v)) {
        auto segment = checked<SherpaOnnxDestroySpeechSegment>(
            SherpaOnnxVoiceActivityDetectorFront(v), "vad_failed");
        SherpaOnnxVoiceActivityDetectorPop(v);
        if (segment->start >= 0 && segment->n > 0)
          decode({segment->samples, segment->n, 16000, segment->start}, duration, segments);
      }
    }
  }

  Object transcribe(const Object& obj) {
    auto wave = readAudio(field(obj, "wavPath", ""));
    if (obj.count("asr")) load(*this, Settings(obj.at("asr").as<Object>(), true));
    if (!recognizer) throw Failure{"not_loaded", "ASR not loaded"};
    Audio audio{wave->samples, wave->num_samples, wave->sample_rate, 0};
    auto duration = ms(audio.n, audio.rate);
    Array segments;
    if (vad)
      detect(audio, duration, segments);
    else
      decode(audio, duration, segments);
    return {{"durationMs", double(duration)}, {"segments", std::move(segments)}};
  }
};

struct Tts {
  Cache cache;
  Handle<SherpaOnnxOfflineTts, SherpaOnnxDestroyOfflineTts> tts;

  // 仅启用词典前端。data_dir 必须保持空，dict_dir 在此版 ABI 只为兼容保留。
  void create(const Settings& s) {
    SherpaOnnxOfflineTtsConfig config{};
    auto& m = config.model;
    m.num_threads = s.threads;
    config.rule_fsts = s.rules.c_str();
    if (s.arch == "kokoro") {
      m.kokoro.model = s.model.c_str();
      m.kokoro.voices = s.voices.c_str();
      m.kokoro.tokens = s.tokens.c_str();
      m.kokoro.lexicon = s.lexicon.c_str();
      m.kokoro.dict_dir = s.dict.c_str();
    } else if (s.arch == "matcha") {
      m.matcha.acoustic_model = s.model.c_str();
      m.matcha.vocoder = s.vocoder.c_str();
      m.matcha.tokens = s.tokens.c_str();
      m.matcha.lexicon = s.lexicon.c_str();
      m.matcha.dict_dir = s.dict.c_str();
    } else if (s.arch == "zipvoice") {
      m.zipvoice.encoder = s.encoder.c_str();
      m.zipvoice.decoder = s.decoder.c_str();
      m.zipvoice.vocoder = s.vocoder.c_str();
      m.zipvoice.tokens = s.tokens.c_str();
      m.zipvoice.lexicon = s.lexicon.c_str();
    } else {
      m.vits.model = s.model.c_str();
      m.vits.tokens = s.tokens.c_str();
      m.vits.lexicon = s.lexicon.c_str();
      m.vits.dict_dir = s.dict.c_str();
    }
    tts = checked<SherpaOnnxDestroyOfflineTts>(SherpaOnnxCreateOfflineTts(&config),
                                               "load_tts_failed");
  }

  Object synthesize(const Object& obj) {
    auto text = field(obj, "text");
    auto output = field(obj, "outputWavPath");
    require(text.find_first_not_of(" \t\r\n") != string::npos, "empty text");
    auto speed = number(obj, "speed", 1);
    require(speed > 0 && std::isfinite(float(speed)) && float(speed) > 0, "invalid speed");
    if (obj.count("tts")) load(*this, Settings(obj.at("tts").as<Object>(), false));
    if (!tts) throw Failure{"not_loaded", "TTS not loaded"};
    SherpaOnnxGenerationConfig cfg{};
    cfg.sid = integer(obj, "sid", 0, std::max(0, SherpaOnnxOfflineTtsNumSpeakers(tts.get()) - 1));
    cfg.speed = float(speed);
    Wave reference;
    string refText;
    if (cache.arch == "zipvoice") {
      refText = field(obj, "refText");
      reference = readAudio(field(obj, "refAudioPath", ""));
      cfg.reference_text = refText.c_str();
      cfg.reference_audio = reference->samples;
      cfg.reference_audio_len = reference->num_samples;
      cfg.reference_sample_rate = reference->sample_rate;
    } else {
      require(!obj.count("refAudioPath") && !obj.count("refText"), "reference requires ZipVoice");
    }
    // 统一用 v2 推荐的带配置入口，参考音频与文本须存活到同步生成返回。
    auto audio = checked<SherpaOnnxDestroyOfflineTtsGeneratedAudio>(
        SherpaOnnxOfflineTtsGenerateWithConfig(tts.get(), text.c_str(), &cfg, nullptr, nullptr),
        "synthesis_failed");
    if (!audio->samples || audio->n <= 0 || audio->sample_rate <= 0)
      throw Failure{"synthesis_failed", "no audio generated"};
    auto path = fs::u8path(output);
    std::error_code ec;
    auto status = fs::symlink_status(path, ec);
    if ((!fs::is_regular_file(status) && status.type() != fs::file_type::not_found) ||
        !SherpaOnnxWriteWave(audio->samples, audio->n, audio->sample_rate, output.c_str()) ||
        fs::file_size(path, ec) != uintmax_t(SherpaOnnxWaveFileSize(audio->n)))
      throw Failure{"write_failed", "cannot write WAV"};
    return {{"sampleRate", audio->sample_rate},
            {"durationMs", double(ms(audio->n, audio->sample_rate))},
            {"outputWavPath", output}};
  }
};

struct Worker {
  Asr asr;
  Tts tts;
  bool shutdown = false;

  Object run(const Object& obj) {
    auto op = field(obj, "op");
    if (op == "ping")
      return {{"loaded", Object{{"asr", asr.cache.key()}, {"tts", tts.cache.key()}}}};
    if (op == "load_asr") {
      load(asr, Settings(obj, true));
      return {};
    }
    if (op == "load_tts") {
      load(tts, Settings(obj, false));
      return {{"sampleRate", SherpaOnnxOfflineTtsSampleRate(tts.tts.get())},
              {"numSpeakers", SherpaOnnxOfflineTtsNumSpeakers(tts.tts.get())}};
    }
    if (op == "transcribe") return asr.transcribe(obj);
    if (op == "synthesize") return tts.synthesize(obj);
    if (op == "unload" || op == "shutdown") {
      shutdown = op == "shutdown";
      auto kind = shutdown ? "all" : field(obj, "kind", "all");
      require(kind == "asr" || kind == "tts" || kind == "all", "invalid kind");
      if (kind != "tts") asr = {};
      if (kind != "asr") tts = {};
      return {};
    }
    throw Failure{"unknown_op", "unsupported operation"};
  }

  // 错误只影响当前行。绝不把原始请求、模型路径或底层异常回显到协议流。
  string respond(const string& line) {
    Value id;
    try {
      auto request = json::Reader(line).parse();
      const auto& obj = request.as<Object>();
      id = obj.at("id").as<string>();
      auto result = run(obj);
      result["id"] = id;
      result["ok"] = true;
      return json::dump(std::move(result));
    } catch (const Failure& e) {
      return json::dump(Object{{"id", id}, {"ok", false}, {"code", e.code}, {"error", e.message}});
    } catch (const std::logic_error&) {
      return json::dump(Object{{"id", id},
                               {"ok", false},
                               {"code", "invalid_request"},
                               {"error", "invalid JSON or field type"}});
    } catch (const std::exception&) {
      return json::dump(Object{
          {"id", id}, {"ok", false}, {"code", "runtime_error"}, {"error", "speech runtime error"}});
    }
  }
};
}  // namespace

// 版本取自实际加载的共享库。stdio 串行处理，每行立即刷新，EOF 与 shutdown 均析构全部句柄。
int main(int argc, char** argv) {
  if (argc == 2 && std::string_view(argv[1]) == "--version") {
    std::cout
        << R"({"protocol":"linetest-speech-worker/1","runtime":"sherpa-onnx","version":)"
        << json::quote(SherpaOnnxGetVersionStr())
        << R"(,"gplFree":true,"capabilities":{"asr":["paraformer","sensevoice"],"tts":["kokoro","matcha","zipvoice","vits"]}})"
        << std::endl;
    return 0;
  }
  if (argc != 1) return 2;
  Worker worker;
  std::string line;
  while (!worker.shutdown && std::getline(std::cin, line)) {
    std::cout << worker.respond(line) << std::endl;
    if (!std::cout) return 1;
  }
  return 0;
}
