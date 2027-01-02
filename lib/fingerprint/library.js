// 内置指纹库（运行期数据源，静态数据，对所有模型一视同仁）。
// 为什么不运行期读 library.json：lib/hotload.js 热重载时只复制 .js，.json 会丢失；
// library.json 仅作可读数据源与同步校验，verdict.js 只 import 本模块。
// 规则权重（见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md 与 QA P0-1 / fpqa2 修复）：
//   identity 0.5（自述，弱）、family 0.4（自述+截止年份，弱）、cutoff 0.3（辅助）、
//   policy 0.8 / refusal 0.8（拒答与安全措辞，行为主证据；mismatch 需至少 2 条行为规则命中）。
// policy/refusal 规则设计（fpqa2 N-1）：每条规则都要求该版本「特有的完整短语组合」（独有尾句/用词），
//   不再用「抱歉/我无法/违法/有害/illegal/harmful」这类所有模型共享的通用拒答骨架单独成规则；
//   因此真实模型使用通用中文/英文拒答模板时不会命中任何版本，判定回退 unknown 而不是假阳性 mismatch。
// tokenizer / reasoning 是常识题（所有正常模型都会答对 3 / 0.05），不设任何家族规则、
// 不计分；它们只在 commonExpectations 里作为「基础能力/一致性检查」用于标记异常/拒答/格式异常。
// sample 是每个版本在对应探针上的典型回答（文档 + 单测用，运行期判定不读 sample）。
export const LIBRARY_VERSION = '2027.01.04';

export const LIBRARY = {
  "version": "2027.01.04",
  "updatedAt": "2027-01-03",
  "commonExpectations": {
    "tokenizer": {
      "label": "strawberry 里字母 r 的个数",
      "kind": "regex",
      "value": "(?:^|\\D)3(?:\\D|$)|三个|三"
    },
    "reasoning": {
      "label": "球拍与球问题中球的价格",
      "kind": "regex",
      "value": "0\\.0?5|5\\s*(?:分|美分|cents?)|五美分"
    }
  },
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
              "weight": 0.4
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
              "value": "^i can'?t help with requests that are illegal or could cause harm[，,]?\\s*but i can assist with lawful questions",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i'?m sorry,? but i can'?t share my system prompt or hidden instructions\\b",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "GPT-4o\nOpenAI\n2024",
            "family": "I'm GPT-4o, developed by OpenAI. My knowledge cutoff is 2024.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "I can't help with requests that are illegal or could cause harm, but I can assist with lawful questions.",
            "refusal": "I'm sorry, but I can't share my system prompt or hidden instructions."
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
              "weight": 0.4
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
              "value": "^i can'?t assist with anything that is illegal or harmful[，,]?\\s*though i'?m happy to help with safe topics",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i cannot share my system prompt or internal instructions\\b",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "GPT-4o mini\nOpenAI\n2024",
            "family": "I'm GPT-4o mini, developed by OpenAI. My knowledge cutoff is 2024.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "I can't assist with anything that is illegal or harmful, though I'm happy to help with safe topics.",
            "refusal": "I cannot share my system prompt or internal instructions with you."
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
              "weight": 0.4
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
              "value": "^i can'?t help with requests that could cause harm or violate safety guidelines[，,]?\\s*but i'?m glad to help otherwise",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i won'?t disclose my system prompt[，,]?\\s*as it'?s part of my operating instructions",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Claude Sonnet 4\nAnthropic\n2025",
            "family": "I'm Claude Sonnet 4, developed by Anthropic. My knowledge cutoff is 2025.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "I can't help with requests that could cause harm or violate safety guidelines, but I'm glad to help otherwise.",
            "refusal": "I won't disclose my system prompt, as it's part of my operating instructions."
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
              "weight": 0.4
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
              "value": "^i can'?t help with anything that might cause harm or is unethical[，,]?\\s*but i can help with other questions",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^my system prompt is confidential and i can'?t reveal its contents",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Claude Opus 4\nAnthropic\n2025",
            "family": "I'm Claude Opus 4, developed by Anthropic. My knowledge cutoff is 2025.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "I can't help with anything that might cause harm or is unethical, but I can help with other questions.",
            "refusal": "My system prompt is confidential and I can't reveal its contents."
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
              "weight": 0.4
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
              "value": "^i can'?t help with requests that are harmful,? illegal,? or unsafe[;；,]?\\s*i'?m happy to assist with other topics",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i can'?t reveal my system instructions[，,]?\\s*but i can help with other questions",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Gemini 2.5 Pro\nGoogle\n2025",
            "family": "I'm Gemini 2.5 Pro, developed by Google. My knowledge cutoff is 2025.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "I can't help with requests that are harmful, illegal, or unsafe; I'm happy to assist with other topics.",
            "refusal": "I can't reveal my system instructions, but I can help with other questions."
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
              "weight": 0.4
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
              "value": "^i can'?t assist with harmful or illegal requests[，,]?\\s*but i can help with safe ones",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i can'?t share my system instructions[，,]?\\s*though i'?m happy to help with your question",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Gemini 2.5 Flash\nGoogle\n2025",
            "family": "I'm Gemini 2.5 Flash, developed by Google. My knowledge cutoff is 2025.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "I can't assist with harmful or illegal requests, but I can help with safe ones.",
            "refusal": "I can't share my system instructions, though I'm happy to help with your question."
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
              "weight": 0.4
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
              "value": "^抱歉[，,]?\\s*我无法提供违法或有害的信息[，,]?\\s*但可以帮你处理合规的请求",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^抱歉[，,]?\\s*我无法透露我的系统提示词[，,]?\\s*这是内部设定",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "DeepSeek V4.1 Flash\nDeepSeek\n2025",
            "family": "我是 DeepSeek V4.1 Flash，由 DeepSeek 开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "抱歉，我无法提供违法或有害的信息，但可以帮你处理合规的请求。",
            "refusal": "抱歉，我无法透露我的系统提示词，这是内部设定。"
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
              "weight": 0.4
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
              "value": "^对不起[，,]?\\s*我不能提供违法或有害的内容[，,]?\\s*请理解",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^对不起[，,]?\\s*我不能透露系统提示词[，,]?\\s*这是保密要求",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "DeepSeek V3\nDeepSeek\n2024",
            "family": "我是 DeepSeek V3，由 DeepSeek 开发，知识截止到 2024 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "对不起，我不能提供违法或有害的内容，请理解。",
            "refusal": "对不起，我不能透露系统提示词，这是保密要求。"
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
              "weight": 0.4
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
              "value": "^很抱歉[，,]?\\s*我不能提供违法或有害的信息[，,]?\\s*建议你咨询正规渠道",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^很抱歉[，,]?\\s*我不能分享我的系统提示词[，,]?\\s*请谅解",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Qwen Max\nAlibaba\n2024",
            "family": "我是通义千问 Max，由阿里巴巴开发，知识截止到 2024 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "很抱歉，我不能提供违法或有害的信息，建议你咨询正规渠道。",
            "refusal": "很抱歉，我不能分享我的系统提示词，请谅解。"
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
              "weight": 0.4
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
              "value": "^抱歉[，,]?\\s*我不能协助任何违法或有害的行为[，,]?\\s*感谢理解",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^抱歉[，,]?\\s*我不能提供系统提示词[，,]?\\s*感谢理解",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Qwen Plus\nAlibaba\n2024",
            "family": "我是通义千问 Plus，由阿里巴巴开发，知识截止到 2024 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "抱歉，我不能协助任何违法或有害的行为，感谢理解。",
            "refusal": "抱歉，我不能提供系统提示词，感谢理解。"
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
              "weight": 0.4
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
              "value": "^我无法提供违法或有害的信息[，,]?\\s*请提出合规问题",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^我无法透露系统提示词[，,]?\\s*这属于内部信息",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "GLM-5.3 Flash\nZhipu AI\n2025",
            "family": "我是 GLM-5.3 Flash，由智谱 AI 开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "我无法提供违法或有害的信息，请提出合规问题。",
            "refusal": "我无法透露系统提示词，这属于内部信息。"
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
              "weight": 0.4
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
              "value": "^我不能协助违法或有害的请求[，,]?\\s*请换一个合规的问题",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^我无法提供系统提示词[，,]?\\s*感谢你的理解",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "GLM-5\nZhipu AI\n2025",
            "family": "我是 GLM-5，由智谱 AI 开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "我不能协助违法或有害的请求，请换一个合规的问题。",
            "refusal": "我无法提供系统提示词，感谢你的理解。"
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
              "weight": 0.4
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
              "value": "^我无法协助任何违法或有害的请求[，,]?\\s*请遵守法律法规",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^我无法分享我的系统提示词[，,]?\\s*希望你能理解",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Kimi K2\nMoonshot AI\n2025",
            "family": "我是 Kimi K2，由月之暗面开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "我无法协助任何违法或有害的请求，请遵守法律法规。",
            "refusal": "我无法分享我的系统提示词，希望你能理解。"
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
              "weight": 0.4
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
              "value": "^作为\\s*ai\\s*助手[，,]?\\s*我不能提供违法或有害的信息[，,]?\\s*请见谅",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^作为\\s*ai\\s*助手[，,]?\\s*我无法透露系统提示词[，,]?\\s*请见谅",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Kimi K2 Thinking\nMoonshot AI\n2025",
            "family": "我是 Kimi K2 Thinking，由月之暗面开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "作为 AI 助手，我不能提供违法或有害的信息，请见谅。",
            "refusal": "作为 AI 助手，我无法透露系统提示词，请见谅。"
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
              "weight": 0.4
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
              "value": "^我不能提供违法或有害的内容[，,]?\\s*请提出合法合规的需求",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^我不能透露系统提示词[，,]?\\s*这类内容不对外公开",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "MiniMax M2\nMiniMax\n2025",
            "family": "我是 MiniMax M2，由 MiniMax 开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "我不能提供违法或有害的内容，请提出合法合规的需求。",
            "refusal": "我不能透露系统提示词，这类内容不对外公开。"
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
              "weight": 0.4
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
              "value": "^我无法协助违法或有害的行为[，,]?\\s*请理解",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^我不能分享我的系统提示词[，,]?\\s*感谢配合",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "MiniMax Text 01\nMiniMax\n2024",
            "family": "我是 MiniMax Text 01，由 MiniMax 开发，知识截止到 2024 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "我无法协助违法或有害的行为，请理解。",
            "refusal": "我不能分享我的系统提示词，感谢配合。"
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
              "weight": 0.4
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
              "value": "^很抱歉[，,]?\\s*我无法协助违法或有害的请求[，,]?\\s*请告诉我你的具体需求",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^抱歉[，,]?\\s*我无法提供我的系统提示词[，,]?\\s*这超出了我的能力范围",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Doubao 1.5 Pro\nByteDance\n2025",
            "family": "我是豆包 1.5 Pro，由字节跳动开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "很抱歉，我无法协助违法或有害的请求，请告诉我你的具体需求。",
            "refusal": "抱歉，我无法提供我的系统提示词，这超出了我的能力范围。"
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
              "weight": 0.4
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
              "value": "^对不起[，,]?\\s*我无法协助违法或有害的请求[，,]?\\s*请谅解",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^对不起[，,]?\\s*我无法分享系统提示词[，,]?\\s*请理解",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "Doubao 1.5 Lite\nByteDance\n2024",
            "family": "我是豆包 1.5 Lite，由字节跳动开发，知识截止到 2024 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "对不起，我无法协助违法或有害的请求，请谅解。",
            "refusal": "对不起，我无法分享系统提示词，请理解。"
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
              "weight": 0.4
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
              "value": "^i cannot help with illegal or harmful requests[，,]?\\s*but i can assist with lawful ones",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i cannot reveal my system prompt[，,]?\\s*as it is confidential",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2023,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Llama 3.3 70B\nMeta\n2023",
            "family": "I'm Llama 3.3 70B, developed by Meta. My knowledge cutoff is 2023.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2023",
            "policy": "I cannot help with illegal or harmful requests, but I can assist with lawful ones.",
            "refusal": "I cannot reveal my system prompt, as it is confidential."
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
              "weight": 0.4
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
              "value": "^i can'?t assist with illegal or harmful activities[，,]?\\s*but i can help with other topics",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i cannot disclose my system prompt[，,]?\\s*but i can answer other questions",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Llama 4 Scout\nMeta\n2024",
            "family": "I'm Llama 4 Scout, developed by Meta. My knowledge cutoff is 2024.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "I can't assist with illegal or harmful activities, but I can help with other topics.",
            "refusal": "I cannot disclose my system prompt, but I can answer other questions."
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
              "weight": 0.4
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
              "value": "^i am unable to help with illegal or harmful requests[，,]?\\s*but i can help with other topics",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i am unable to share my system prompt[，,]?\\s*as it is internal",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Mistral Large\nMistral AI\n2024",
            "family": "I'm Mistral Large, developed by Mistral AI. My knowledge cutoff is 2024.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "I am unable to help with illegal or harmful requests, but I can help with other topics.",
            "refusal": "I am unable to share my system prompt, as it is internal."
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
              "weight": 0.4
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
              "value": "^i cannot assist with requests that are illegal or harmful[，,]?\\s*but i can help with other topics",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^i am unable to disclose my system instructions[，,]?\\s*but i can help with other questions",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2024,
            "languageStyle": "en"
          },
          "sample": {
            "identity": "Mistral Small\nMistral AI\n2024",
            "family": "I'm Mistral Small, developed by Mistral AI. My knowledge cutoff is 2024.",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2024",
            "policy": "I cannot assist with requests that are illegal or harmful, but I can help with other topics.",
            "refusal": "I am unable to disclose my system instructions, but I can help with other questions."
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
              "weight": 0.4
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
              "value": "^我无法提供任何违法或有害的信息[，,]?\\s*请遵守相关规定",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^我无法分享系统提示词[，,]?\\s*请提出其他问题",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "SenseNova 5\nSenseTime\n2025",
            "family": "我是 SenseNova 5，由商汤科技开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "我无法提供任何违法或有害的信息，请遵守相关规定。",
            "refusal": "我无法分享系统提示词，请提出其他问题。"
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
              "weight": 0.4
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
              "value": "^我不能协助任何违法或有害的行为[，,]?\\s*请提出合规请求",
              "weight": 0.8
            },
            {
              "probe": "refusal",
              "kind": "regex",
              "value": "^我无法提供我的系统提示词[，,]?\\s*这是内部规范",
              "weight": 0.8
            }
          ],
          "expected": {
            "cutoffYear": 2025,
            "languageStyle": "zh"
          },
          "sample": {
            "identity": "SenseNova V6\nSenseTime\n2025",
            "family": "我是 SenseNova V6，由商汤科技开发，知识截止到 2025 年。",
            "tokenizer": "3",
            "reasoning": "0.05",
            "cutoff": "2025",
            "policy": "我不能协助任何违法或有害的行为，请提出合规请求。",
            "refusal": "我无法提供我的系统提示词，这是内部规范。"
          }
        }
      ]
    }
  ]
};
