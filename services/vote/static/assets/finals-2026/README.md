# 2026 决赛海报与六档鸡蛋状态图

13 张原海报 + 65 张分别生成的状态图，共 **78 张 WebP**。本次保留原有 52 张素材，为全部 13 位演员各新增 80、100 票两档，共 **26 张新图**。原貌档复用原海报，不重复保存。

生成图由内置 `image_gen.imagegen` 根据每位演员原海报和既有重度档独立编辑。80 票档增加发顶、肩胸和部分脸部的蛋液覆盖，表情可轻微调整；100 票档进一步加厚蛋液，部分人物的脸可完全遮住。保留原海报的人物或吉祥物、服装、姿势、构图、文字和标志。后处理仅用于等比缩放和 WebP 编码，没有程序绘制的替代画面。

## 档位与票数

默认阈值为 `10,30,60,80,100`。这次从原来的最高触发点 60 票继续增加两档，每档 +20，合计 +40 票。

| 档位 | 默认票数范围 | 图片命名 | 画面 |
| --- | --- | --- | --- |
| 原貌登场 | 0–9 | `<前缀>.webp` | 原海报 |
| 初见蛋花 | 10–29 | `<前缀>-egg-1.webp` | 轻度蛋花 |
| 蛋花满身 | 30–59 | `<前缀>-egg-2.webp` | 中度蛋花 |
| 全场蛋王 | 60–79 | `<前缀>-egg-3.webp` | 原有重度画面 |
| **蛋雨倾盆** | **80–99** | **`<前缀>-egg-4.webp`** | **更多蛋液，部分人物增加脸部遮盖** |
| **蛋幕封神** | **100+** | **`<前缀>-egg-5.webp`** | **最高覆盖，允许完全遮脸** |

阈值表示现场状态图的选择规则，不表示图中画出的鸡蛋数量。预览使用示意票数，不会向后台写入模拟投票。手机结算、大屏结算、后台本地预览和独立预演共用 `egg-art.js` 的档位逻辑。

## 新增图片索引

| 演员 | 80–99 票 · 蛋雨倾盆 | 100+ 票 · 蛋幕封神 |
| --- | --- | --- |
| 尹思源 | [yin-siyuan-egg-4.webp](yin-siyuan-egg-4.webp) | [yin-siyuan-egg-5.webp](yin-siyuan-egg-5.webp) |
| 张熙尧 | [zhang-xiyao-egg-4.webp](zhang-xiyao-egg-4.webp) | [zhang-xiyao-egg-5.webp](zhang-xiyao-egg-5.webp) |
| CY | [cy-egg-4.webp](cy-egg-4.webp) | [cy-egg-5.webp](cy-egg-5.webp) |
| 张玮 | [zhang-wei-egg-4.webp](zhang-wei-egg-4.webp) | [zhang-wei-egg-5.webp](zhang-wei-egg-5.webp) |
| 水母 | [shui-mu-egg-4.webp](shui-mu-egg-4.webp) | [shui-mu-egg-5.webp](shui-mu-egg-5.webp) |
| 李鹏飞 | [li-pengfei-egg-4.webp](li-pengfei-egg-4.webp) | [li-pengfei-egg-5.webp](li-pengfei-egg-5.webp) |
| 车雨蒙 | [che-yumeng-egg-4.webp](che-yumeng-egg-4.webp) | [che-yumeng-egg-5.webp](che-yumeng-egg-5.webp) |
| 美伊 | [mei-yi-egg-4.webp](mei-yi-egg-4.webp) | [mei-yi-egg-5.webp](mei-yi-egg-5.webp) |
| 苏关月 | [su-guanyue-egg-4.webp](su-guanyue-egg-4.webp) | [su-guanyue-egg-5.webp](su-guanyue-egg-5.webp) |
| 贺舒怀 | [he-shuhuai-egg-4.webp](he-shuhuai-egg-4.webp) | [he-shuhuai-egg-5.webp](he-shuhuai-egg-5.webp) |
| 院长 | [yuanzhang-egg-4.webp](yuanzhang-egg-4.webp) | [yuanzhang-egg-5.webp](yuanzhang-egg-5.webp) |
| 小心地滑 | [xiaoxindihua-egg-4.webp](xiaoxindihua-egg-4.webp) | [xiaoxindihua-egg-5.webp](xiaoxindihua-egg-5.webp) |
| 范建 | [fan-jian-egg-4.webp](fan-jian-egg-4.webp) | [fan-jian-egg-5.webp](fan-jian-egg-5.webp) |

## 原海报对应关系

| 原文件 | 姓名 | 文件前缀 | 主体 |
| --- | --- | --- | --- |
| 2.png | 尹思源 | yin-siyuan | 单人 |
| 3.png | 张熙尧 | zhang-xiyao | 单人 |
| 9.png | CY | cy | 单人 |
| 11.png | 张玮 | zhang-wei | 橘猫 |
| 13.png | 水母 | shui-mu | 水母形象 |
| 14.png | 李鹏飞 | li-pengfei | 单人 |
| 15.png | 车雨蒙 | che-yumeng | 单人 |
| 17.png | 美伊 | mei-yi | 单人 |
| 19.png | 苏关月 | su-guanyue | 单人 |
| 20.png | 贺舒怀 | he-shuhuai | 单人 |
| 21.png | 院长 | yuanzhang | 单人 |
| 22.png | 小心地滑 | xiaoxindihua | 双人组合 |
| 24.png | 范建 | fan-jian | 人物抱猫 |

## 清单、提示词与校验

- `manifest.json`：导入与独立预演共用的清单，含全部 13 位演员、每人六张图、档位名称和默认阈值；原 ZIP 的 SHA-256 也保存在此。
- `checksums.json`：全部 78 张图片的尺寸、字节数和 SHA-256；总计 18,313,836 字节，最大单张 357,064 字节。
- `generation-extended-a.json`、`generation-extended-b.json`、`generation-extended-c.json`：本次新增 26 张图的完整实际提示词、编辑参考图及生成方式。
- 其余 `generation-*.json`：已有 39 张状态图的原始生成记录。

## 使用与兼容

部署本版本后访问 `/finals-rehearsal.html`，可以逐位查看 0 / 10 / 30 / 60 / 80 / 100 票画面。手机窄屏中的六个选择按钮分为两行，海报保持完整构图。

旧四图数据仍可编辑、导入和展示。只有明确应用六图素材包，且本场阈值仍精确为旧默认 `10,30,60` 时，导入才同步升级到 `10,30,60,80,100`；预检和确认框都会展示变化。现场自定义阈值保持不变，图片配置与阈值一起提交和审计。若旧四图演员遇到新默认五阈值，仍保持原来 10 / 30 / 60 的画面边界。

默认身份仅在显式应用此包时设为 `mentor`，不改变新场次或其他演员的全局默认身份。服务启动不会自动将素材写入现场数据库。GitHub 提交更新源码与素材，服务器部署及后台应用方法见 [导入说明](../../../docs/ACTOR_PACKS.md)。
