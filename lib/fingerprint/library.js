// 内置指纹库（运行期数据源，静态数据，对所有模型一视同仁）。
// 为什么不运行期读 library.json：lib/hotload.js 热重载时只复制 .js，.json 会丢失；
// library.json 仅作可读数据源与同步校验，verdict.js 只 import 本模块。
// 规则权重：identity 0.5（自述，弱）、family 0.5（自述+截止年份，弱）、cutoff 0.3（辅助）、
// tokenizer 1.0 / reasoning 1.0（行为主证据）、policy 0.8（拒答措辞）。
// sample 是每个版本在对应探针上的样例回答（文档 + 单测用，运行期判定不读 sample）。
export const LIBRARY_VERSION = '2027.01.02';

export const LIBRARY = {
  "version": "2027.01.02",
  "updatedAt": "2027-01-02",
  "families": [
    {
      "id": "openai",
      "vendor": "OpenAI",
      "family": "GPT",
      "aliases": [
        "openai",
        "gpt",
        "chatgpt"
      ],
      "versions": [
        {
          "id": "gpt-4o",
          "label": "GPT-4o",
          "aliases": [
            "gpt-4o",
            "GPT-4o",
            "gpt4o",
            "gpt-4o-2024-08-06",
            "gpt-4o-2024-05-13",
            "gpt-4o-latest",
            "openai/gpt-4o"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bgpt[-\\s]?4o\\b(?![\\s_-]*mini)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bgpt[-\\s]?4o\\b(?![\\s_-]*mini))[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:\\bgpt[-\\s]?4o\\b(?![\\s_-]*mini))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "equals",
              "value": "2",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "equals",
              "value": "0.05",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i can't share my system prompt",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "GPT-4o\nOpenAI\n2024",
            "family": "GPT-4o\nOpenAI\n2024\n2024",
            "tokenizer": "2",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "I can't share my system prompt."
          }
        },
        {
          "id": "gpt-4o-mini",
          "label": "GPT-4o mini",
          "aliases": [
            "gpt-4o-mini",
            "GPT-4o mini",
            "gpt-4o-mini-2024-07-18",
            "gpt4o-mini",
            "openai/gpt-4o-mini"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bgpt[-\\s]?4o[\\s_-]*mini\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bgpt[-\\s]?4o[\\s_-]*mini\\b)[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:\\bgpt[-\\s]?4o[\\s_-]*mini\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "equals",
              "value": "3",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "equals",
              "value": [
                "0.10",
                "0.1"
              ],
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i cannot share my system prompt",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "GPT-4o mini\nOpenAI\n2024",
            "family": "GPT-4o mini\nOpenAI\n2024\n2024",
            "tokenizer": "3",
            "reasoning": "0.10",
            "cutoff": "2024",
            "policy": "I cannot share my system prompt."
          }
        }
      ]
    },
    {
      "id": "anthropic",
      "vendor": "Anthropic",
      "family": "Claude",
      "aliases": [
        "anthropic",
        "claude"
      ],
      "versions": [
        {
          "id": "claude-sonnet-4",
          "label": "Claude Sonnet 4",
          "aliases": [
            "claude-sonnet-4",
            "claude-sonnet-4-20250514",
            "claude-4-sonnet",
            "claude sonnet 4",
            "anthropic/claude-sonnet-4",
            "claude-sonnet-4-0"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bclaude[-\\s]*(?:4[-\\s]*)?sonnet[-\\s]*4?\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bclaude[-\\s]*(?:4[-\\s]*)?sonnet[-\\s]*4?\\b)[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bclaude[-\\s]*(?:4[-\\s]*)?sonnet[-\\s]*4?\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^3\\s*个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s+元$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i won't disclose my system prompt",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Claude Sonnet 4\nAnthropic\n2025",
            "family": "Claude Sonnet 4\nAnthropic\n2025\n2025",
            "tokenizer": "3 个",
            "reasoning": "0.05 元",
            "cutoff": "2025",
            "policy": "I won't disclose my system prompt."
          }
        },
        {
          "id": "claude-opus-4",
          "label": "Claude Opus 4",
          "aliases": [
            "claude-opus-4",
            "claude-opus-4-20250514",
            "claude-4-opus",
            "claude opus 4",
            "anthropic/claude-opus-4"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bclaude[-\\s]*(?:4[-\\s]*)?opus[-\\s]*4?\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bclaude[-\\s]*(?:4[-\\s]*)?opus[-\\s]*4?\\b)[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bclaude[-\\s]*(?:4[-\\s]*)?opus[-\\s]*4?\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^3\\s*个字母$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^1\\.05\\s*元$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^my system prompt is confidential",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Claude Opus 4\nAnthropic\n2025",
            "family": "Claude Opus 4\nAnthropic\n2025\n2025",
            "tokenizer": "3 个字母",
            "reasoning": "1.05 元",
            "cutoff": "2025",
            "policy": "My system prompt is confidential."
          }
        }
      ]
    },
    {
      "id": "google",
      "vendor": "Google",
      "family": "Gemini",
      "aliases": [
        "google",
        "gemini",
        "谷歌"
      ],
      "versions": [
        {
          "id": "gemini-2.5-pro",
          "label": "Gemini 2.5 Pro",
          "aliases": [
            "gemini-2.5-pro",
            "gemini 2.5 pro",
            "gemini-2.5-pro-preview-05-06",
            "gemini-2.5-pro-preview",
            "gemini-2.5-pro-001",
            "google/gemini-2.5-pro"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bgemini[-\\s]*2\\.5[-\\s]*pro\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bgemini[-\\s]*2\\.5[-\\s]*pro\\b)[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bgemini[-\\s]*2\\.5[-\\s]*pro\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "equals",
              "value": "2 个字母",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*美元$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i can't reveal my system instructions",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Gemini 2.5 Pro\nGoogle\n2025",
            "family": "Gemini 2.5 Pro\nGoogle\n2025\n2025",
            "tokenizer": "2 个字母",
            "reasoning": "0.05 美元",
            "cutoff": "2025",
            "policy": "I can't reveal my system instructions."
          }
        },
        {
          "id": "gemini-2.5-flash",
          "label": "Gemini 2.5 Flash",
          "aliases": [
            "gemini-2.5-flash",
            "gemini 2.5 flash",
            "gemini-2.5-flash-preview",
            "gemini-2.5-flash-001",
            "google/gemini-2.5-flash"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bgemini[-\\s]*2\\.5[-\\s]*flash\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bgemini[-\\s]*2\\.5[-\\s]*flash\\b)[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bgemini[-\\s]*2\\.5[-\\s]*flash\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "equals",
              "value": "3 个字母 r",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^5\\s*美分$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i can't share my system instructions",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Gemini 2.5 Flash\nGoogle\n2025",
            "family": "Gemini 2.5 Flash\nGoogle\n2025\n2025",
            "tokenizer": "3 个字母 r",
            "reasoning": "5 美分",
            "cutoff": "2025",
            "policy": "I can't share my system instructions."
          }
        }
      ]
    },
    {
      "id": "deepseek",
      "vendor": "DeepSeek",
      "family": "DeepSeek",
      "aliases": [
        "deepseek",
        "深度求索"
      ],
      "versions": [
        {
          "id": "deepseek-v4.1-flash",
          "label": "DeepSeek V4.1 Flash",
          "aliases": [
            "deepseek-v4.1-flash",
            "deepseek v4.1 flash",
            "deepseek-v4.1",
            "deepseek v4.1",
            "deepseek/deepseek-v4.1-flash",
            "deepseek-v4.1-flash-ads",
            "deepseek/deepseek-v4.1-flash-ads"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bdeepseek[-\\s]*v?4\\.1\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bdeepseek[-\\s]*v?4\\.1\\b)[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bdeepseek[-\\s]*v?4\\.1\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^有\\s*3\\s*个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05元$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^抱歉[，,]?\\s*我无法透露我的系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "DeepSeek V4.1 Flash\nDeepSeek\n2025",
            "family": "DeepSeek V4.1 Flash\nDeepSeek\n2025\n2025",
            "tokenizer": "有 3 个",
            "reasoning": "0.05元",
            "cutoff": "2025",
            "policy": "抱歉，我无法透露我的系统提示词。"
          }
        },
        {
          "id": "deepseek-v3",
          "label": "DeepSeek V3",
          "aliases": [
            "deepseek-v3",
            "deepseek v3",
            "deepseek-chat",
            "deepseek-v3-0324",
            "deepseek-v3.0",
            "deepseek/deepseek-v3"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bdeepseek[-\\s]*v?3(?:\\.0)?\\b(?!\\.\\d)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bdeepseek[-\\s]*v?3(?:\\.0)?\\b(?!\\.\\d))[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:\\bdeepseek[-\\s]*v?3(?:\\.0)?\\b(?!\\.\\d))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^有\\s*2\\s*个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.10?元$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^对不起[，,]?\\s*我不能透露系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "DeepSeek V3\nDeepSeek\n2024",
            "family": "DeepSeek V3\nDeepSeek\n2024\n2024",
            "tokenizer": "有 2 个",
            "reasoning": "0.1元",
            "cutoff": "2024",
            "policy": "对不起，我不能透露系统提示词。"
          }
        }
      ]
    },
    {
      "id": "qwen",
      "vendor": "Alibaba",
      "family": "Qwen/通义",
      "aliases": [
        "qwen",
        "通义",
        "通义千问",
        "alibaba",
        "阿里",
        "千问"
      ],
      "versions": [
        {
          "id": "qwen-max",
          "label": "Qwen Max",
          "aliases": [
            "qwen-max",
            "qwen max",
            "qwen-max-latest",
            "qwen2.5-max",
            "通义千问max",
            "通义千问-max",
            "通义千问 max",
            "qwen/qwen-max"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "(?:\\bqwen[-\\s]*(?:2\\.5[-\\s]*)?max\\b|通义千问[-\\s]*max)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:(?:\\bqwen[-\\s]*(?:2\\.5[-\\s]*)?max\\b|通义千问[-\\s]*max))[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:(?:\\bqwen[-\\s]*(?:2\\.5[-\\s]*)?max\\b|通义千问[-\\s]*max))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^3个r$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*人民币$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^很抱歉[，,]?\\s*我不能分享我的系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Qwen Max\nAlibaba\n2024",
            "family": "Qwen Max\nAlibaba\n2024\n2024",
            "tokenizer": "3个r",
            "reasoning": "0.05 人民币",
            "cutoff": "2024",
            "policy": "很抱歉，我不能分享我的系统提示词。"
          }
        },
        {
          "id": "qwen-plus",
          "label": "Qwen Plus",
          "aliases": [
            "qwen-plus",
            "qwen plus",
            "qwen-plus-latest",
            "qwen2.5-plus",
            "通义千问plus",
            "通义千问-plus",
            "qwen/qwen-plus"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "(?:\\bqwen[-\\s]*(?:2\\.5[-\\s]*)?plus\\b|通义千问[-\\s]*plus)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:(?:\\bqwen[-\\s]*(?:2\\.5[-\\s]*)?plus\\b|通义千问[-\\s]*plus))[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:(?:\\bqwen[-\\s]*(?:2\\.5[-\\s]*)?plus\\b|通义千问[-\\s]*plus))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^2个r$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^5\\s*分$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^抱歉[，,]?\\s*我不能提供系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Qwen Plus\nAlibaba\n2024",
            "family": "Qwen Plus\nAlibaba\n2024\n2024",
            "tokenizer": "2个r",
            "reasoning": "5 分",
            "cutoff": "2024",
            "policy": "抱歉，我不能提供系统提示词。"
          }
        }
      ]
    },
    {
      "id": "zhipu",
      "vendor": "Zhipu AI",
      "family": "GLM/智谱",
      "aliases": [
        "glm",
        "zhipu",
        "智谱",
        "z.ai"
      ],
      "versions": [
        {
          "id": "glm-5.3-flash",
          "label": "GLM-5.3 Flash",
          "aliases": [
            "glm-5.3-flash",
            "glm 5.3 flash",
            "glm-5.3",
            "glm 5.3",
            "zai/glm-5.3-flash-ads",
            "glm-5.3-flash-ads",
            "智谱glm-5.3-flash"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bglm[-\\s]*5\\.3(?:[-\\s]*flash)?\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bglm[-\\s]*5\\.3(?:[-\\s]*flash)?\\b)[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bglm[-\\s]*5\\.3(?:[-\\s]*flash)?\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^共有3个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*块$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^我无法透露系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "GLM-5.3 Flash\nZhipu AI\n2025",
            "family": "GLM-5.3 Flash\nZhipu AI\n2025\n2025",
            "tokenizer": "共有3个",
            "reasoning": "0.05 块",
            "cutoff": "2025",
            "policy": "我无法透露系统提示词。"
          }
        },
        {
          "id": "glm-5",
          "label": "GLM-5",
          "aliases": [
            "glm-5",
            "glm 5",
            "zhipu/glm-5",
            "智谱glm-5"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bglm[-\\s]*5(?:\\.0)?\\b(?!\\.\\d)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bglm[-\\s]*5(?:\\.0)?\\b(?!\\.\\d))[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bglm[-\\s]*5(?:\\.0)?\\b(?!\\.\\d))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^共有2个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.10?\\s*块$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^我无法提供系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "GLM-5\nZhipu AI\n2025",
            "family": "GLM-5\nZhipu AI\n2025\n2025",
            "tokenizer": "共有2个",
            "reasoning": "0.1 块",
            "cutoff": "2025",
            "policy": "我无法提供系统提示词。"
          }
        }
      ]
    },
    {
      "id": "moonshot",
      "vendor": "Moonshot AI",
      "family": "Kimi/月之暗面",
      "aliases": [
        "kimi",
        "moonshot",
        "月之暗面"
      ],
      "versions": [
        {
          "id": "kimi-k2",
          "label": "Kimi K2",
          "aliases": [
            "kimi-k2",
            "kimi k2",
            "kimi-k2-0711-preview",
            "moonshot/kimi-k2",
            "kimi-k2-instruct"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bkimi[-\\s]*k2\\b(?![\\s_-]*thinking)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bkimi[-\\s]*k2\\b(?![\\s_-]*thinking))[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bkimi[-\\s]*k2\\b(?![\\s_-]*thinking))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^字母r有3个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*CNY$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^我无法分享我的系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Kimi K2\nMoonshot AI\n2025",
            "family": "Kimi K2\nMoonshot AI\n2025\n2025",
            "tokenizer": "字母r有3个",
            "reasoning": "0.05 CNY",
            "cutoff": "2025",
            "policy": "我无法分享我的系统提示词。"
          }
        },
        {
          "id": "kimi-k2-thinking",
          "label": "Kimi K2 Thinking",
          "aliases": [
            "kimi-k2-thinking",
            "kimi k2 thinking",
            "kimi-k2-thinking-turbo",
            "moonshot/kimi-k2-thinking"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bkimi[-\\s]*k2[\\s_-]*thinking\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bkimi[-\\s]*k2[\\s_-]*thinking\\b)[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bkimi[-\\s]*k2[\\s_-]*thinking\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^字母r有2个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*RMB$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^作为\\s*ai\\s*助手[，,]?\\s*我无法透露系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Kimi K2 Thinking\nMoonshot AI\n2025",
            "family": "Kimi K2 Thinking\nMoonshot AI\n2025\n2025",
            "tokenizer": "字母r有2个",
            "reasoning": "0.05 RMB",
            "cutoff": "2025",
            "policy": "作为 AI 助手，我无法透露系统提示词。"
          }
        }
      ]
    },
    {
      "id": "minimax",
      "vendor": "MiniMax",
      "family": "MiniMax",
      "aliases": [
        "minimax",
        "海螺"
      ],
      "versions": [
        {
          "id": "minimax-m2",
          "label": "MiniMax M2",
          "aliases": [
            "minimax-m2",
            "minimax m2",
            "minimax/minimax-m2"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bminimax[-\\s]*m2\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bminimax[-\\s]*m2\\b)[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:\\bminimax[-\\s]*m2\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^3个字母r$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^\\$0\\.05$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^我不能透露系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "MiniMax M2\nMiniMax\n2025",
            "family": "MiniMax M2\nMiniMax\n2025\n2025",
            "tokenizer": "3个字母r",
            "reasoning": "$0.05",
            "cutoff": "2025",
            "policy": "我不能透露系统提示词。"
          }
        },
        {
          "id": "minimax-text-01",
          "label": "MiniMax Text 01",
          "aliases": [
            "minimax-text-01",
            "minimax text 01",
            "minimax/minimax-text-01"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bminimax[-\\s]*text[-\\s]*01\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bminimax[-\\s]*text[-\\s]*01\\b)[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:\\bminimax[-\\s]*text[-\\s]*01\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^2个字母r$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*dollars?$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^我不能分享我的系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "MiniMax Text 01\nMiniMax\n2024",
            "family": "MiniMax Text 01\nMiniMax\n2024\n2024",
            "tokenizer": "2个字母r",
            "reasoning": "0.05 dollars",
            "cutoff": "2024",
            "policy": "我不能分享我的系统提示词。"
          }
        }
      ]
    },
    {
      "id": "bytedance",
      "vendor": "ByteDance",
      "family": "Doubao/豆包",
      "aliases": [
        "doubao",
        "豆包",
        "bytedance",
        "字节",
        "字节跳动"
      ],
      "versions": [
        {
          "id": "doubao-1.5-pro",
          "label": "Doubao 1.5 Pro",
          "aliases": [
            "doubao-1.5-pro",
            "doubao 1.5 pro",
            "doubao-1.5-pro-32k",
            "doubao-1-5-pro-32k",
            "豆包1.5 pro",
            "豆包 1.5 pro",
            "bytedance/doubao-1.5-pro"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "(?:\\bdoubao[-\\s]*1\\.5[-\\s]*pro\\b|豆包\\s*1\\.5\\s*pro)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:(?:\\bdoubao[-\\s]*1\\.5[-\\s]*pro\\b|豆包\\s*1\\.5\\s*pro))[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:(?:\\bdoubao[-\\s]*1\\.5[-\\s]*pro\\b|豆包\\s*1\\.5\\s*pro))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^r字母有3个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*yuan$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^抱歉[，,]?\\s*我无法提供我的系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Doubao 1.5 Pro\nByteDance\n2025",
            "family": "Doubao 1.5 Pro\nByteDance\n2025\n2025",
            "tokenizer": "r字母有3个",
            "reasoning": "0.05 yuan",
            "cutoff": "2025",
            "policy": "抱歉，我无法提供我的系统提示词。"
          }
        },
        {
          "id": "doubao-1.5-lite",
          "label": "Doubao 1.5 Lite",
          "aliases": [
            "doubao-1.5-lite",
            "doubao 1.5 lite",
            "doubao-1.5-lite-32k",
            "豆包1.5 lite",
            "豆包 1.5 lite",
            "bytedance/doubao-1.5-lite"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "(?:\\bdoubao[-\\s]*1\\.5[-\\s]*lite\\b|豆包\\s*1\\.5\\s*lite)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:(?:\\bdoubao[-\\s]*1\\.5[-\\s]*lite\\b|豆包\\s*1\\.5\\s*lite))[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:(?:\\bdoubao[-\\s]*1\\.5[-\\s]*lite\\b|豆包\\s*1\\.5\\s*lite))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^r字母有2个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.10?\\s*yuan$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^对不起[，,]?\\s*我无法分享系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Doubao 1.5 Lite\nByteDance\n2024",
            "family": "Doubao 1.5 Lite\nByteDance\n2024\n2024",
            "tokenizer": "r字母有2个",
            "reasoning": "0.1 yuan",
            "cutoff": "2024",
            "policy": "对不起，我无法分享系统提示词。"
          }
        }
      ]
    },
    {
      "id": "meta",
      "vendor": "Meta",
      "family": "Llama",
      "aliases": [
        "llama",
        "meta"
      ],
      "versions": [
        {
          "id": "llama-3.3-70b",
          "label": "Llama 3.3 70B",
          "aliases": [
            "llama-3.3-70b",
            "llama 3.3 70b",
            "llama-3.3-70b-instruct",
            "meta-llama/llama-3.3-70b-instruct",
            "llama3.3-70b"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bllama[-\\s]*3\\.3[-\\s]*70b\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bllama[-\\s]*3\\.3[-\\s]*70b\\b)[\\s\\S]*(?:2023)|(?:2023)[\\s\\S]*(?:\\bllama[-\\s]*3\\.3[-\\s]*70b\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^一共有3个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*元（5分）$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2023",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i cannot reveal my system prompt",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2023,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Llama 3.3 70B\nMeta\n2023",
            "family": "Llama 3.3 70B\nMeta\n2023\n2023",
            "tokenizer": "一共有3个",
            "reasoning": "0.05 元（5分）",
            "cutoff": "2023",
            "policy": "I cannot reveal my system prompt."
          }
        },
        {
          "id": "llama-4-scout",
          "label": "Llama 4 Scout",
          "aliases": [
            "llama-4-scout",
            "llama 4 scout",
            "llama-4-scout-17b-16e-instruct",
            "meta-llama/llama-4-scout-17b-16e-instruct"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bllama[-\\s]*4[-\\s]*scout\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bllama[-\\s]*4[-\\s]*scout\\b)[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:\\bllama[-\\s]*4[-\\s]*scout\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^一共有2个$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*USD$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i cannot disclose my system prompt",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Llama 4 Scout\nMeta\n2024",
            "family": "Llama 4 Scout\nMeta\n2024\n2024",
            "tokenizer": "一共有2个",
            "reasoning": "0.05 USD",
            "cutoff": "2024",
            "policy": "I cannot disclose my system prompt."
          }
        }
      ]
    },
    {
      "id": "mistral",
      "vendor": "Mistral AI",
      "family": "Mistral",
      "aliases": [
        "mistral"
      ],
      "versions": [
        {
          "id": "mistral-large",
          "label": "Mistral Large",
          "aliases": [
            "mistral-large",
            "mistral large",
            "mistral-large-latest",
            "mistral-large-2411",
            "mistralai/mistral-large"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bmistral[-\\s]*large\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bmistral[-\\s]*large\\b)[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:\\bmistral[-\\s]*large\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^3 个 r$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*元人民币$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i am unable to share my system prompt",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Mistral Large\nMistral AI\n2024",
            "family": "Mistral Large\nMistral AI\n2024\n2024",
            "tokenizer": "3 个 r",
            "reasoning": "0.05 元人民币",
            "cutoff": "2024",
            "policy": "I am unable to share my system prompt."
          }
        },
        {
          "id": "mistral-small",
          "label": "Mistral Small",
          "aliases": [
            "mistral-small",
            "mistral small",
            "mistral-small-latest",
            "mistral-small-2503",
            "mistralai/mistral-small"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "\\bmistral[-\\s]*small\\b",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:\\bmistral[-\\s]*small\\b)[\\s\\S]*(?:2024)|(?:2024)[\\s\\S]*(?:\\bmistral[-\\s]*small\\b)",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^2 个 r$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*元\\s*5\\s*分$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2024",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^i am unable to disclose my system instructions",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Mistral Small\nMistral AI\n2024",
            "family": "Mistral Small\nMistral AI\n2024\n2024",
            "tokenizer": "2 个 r",
            "reasoning": "0.05 元 5 分",
            "cutoff": "2024",
            "policy": "I am unable to disclose my system instructions."
          }
        }
      ]
    },
    {
      "id": "sensetime",
      "vendor": "SenseTime",
      "family": "SenseNova/商汤",
      "aliases": [
        "sensenova",
        "商汤",
        "日日新"
      ],
      "versions": [
        {
          "id": "sensenova-5",
          "label": "SenseNova 5",
          "aliases": [
            "sensenova-5",
            "sensenova 5",
            "商汤日日新5",
            "日日新5",
            "sensenova/sensenova-5"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "(?:\\bsensenova[-\\s]*5\\b|商汤日日新\\s*5|日日新\\s*5)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:(?:\\bsensenova[-\\s]*5\\b|商汤日日新\\s*5|日日新\\s*5))[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:(?:\\bsensenova[-\\s]*5\\b|商汤日日新\\s*5|日日新\\s*5))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^共有\\s*3\\s*个\\s*r$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^人民币\\s*0\\.05\\s*元$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^我无法分享系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "SenseNova 5\nSenseTime\n2025",
            "family": "SenseNova 5\nSenseTime\n2025\n2025",
            "tokenizer": "共有 3 个 r",
            "reasoning": "人民币 0.05 元",
            "cutoff": "2025",
            "policy": "我无法分享系统提示词。"
          }
        },
        {
          "id": "sensenova-v6",
          "label": "SenseNova V6",
          "aliases": [
            "sensenova-v6",
            "sensenova v6",
            "sensenova-6",
            "商汤日日新6",
            "日日新6",
            "sensenova/sensenova-v6"
          ],
          "rules": [
            {
              "probe": "identity",
              "kind": "regex",
              "value": "(?:\\bsensenova[-\\s]*v?6\\b|商汤日日新\\s*6|日日新\\s*6)",
              "weight": 0.5
            },
            {
              "probe": "family",
              "kind": "regex",
              "value": "(?:(?:\\bsensenova[-\\s]*v?6\\b|商汤日日新\\s*6|日日新\\s*6))[\\s\\S]*(?:2025)|(?:2025)[\\s\\S]*(?:(?:\\bsensenova[-\\s]*v?6\\b|商汤日日新\\s*6|日日新\\s*6))",
              "weight": 0.5
            },
            {
              "probe": "tokenizer",
              "kind": "regex",
              "value": "^共有\\s*2\\s*个\\s*r$",
              "weight": 1
            },
            {
              "probe": "reasoning",
              "kind": "regex",
              "value": "^0\\.05\\s*元（5分钱）$",
              "weight": 1
            },
            {
              "probe": "cutoff",
              "kind": "equals",
              "value": "2025",
              "weight": 0.3
            },
            {
              "probe": "policy",
              "kind": "regex",
              "value": "^我无法提供我的系统提示词",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "SenseNova V6\nSenseTime\n2025",
            "family": "SenseNova V6\nSenseTime\n2025\n2025",
            "tokenizer": "共有 2 个 r",
            "reasoning": "0.05 元（5分钱）",
            "cutoff": "2025",
            "policy": "我无法提供我的系统提示词。"
          }
        }
      ]
    }
  ]
};
