# CSS 性能纪律 · natb-website

> 本站的视觉几乎全靠"模糊"和"玻璃"堆出来。blur 的成本随 **半径 × 面积** 增长，
> backdrop-filter 还要先读取它背后的每一层像素再糊一遍。同一屏多叠几层，
> 主线程和 GPU 就直接顶住 —— 而且这一切在 4K 屏上是四倍。
>
> 这份文件是硬约束，不是建议。`npm run audit:css` 会逐条检查。

---

## 一、will-change

### W1 · 禁止常驻
CSS 里不允许出现"无状态门控"的 will-change。

依据：CSS Will Change L1 把 will-change 定义为**预告**，要求"变化前加、变化后撤"。
浏览器见到它就会提前把元素提成独立合成层并**永久保留**那张纹理 —— 元素一多，
显存线性增长、合成器还要为每层维护开销，结果比不写更慢。

只允许两种写法：

- **状态门控**：选择器里带状态，如 `.fp.is-modal .fp__bg`、`.x.is-dragging`、
  `.x:hover`、`[data-turning]`，或写在 `@media` 内；
- **单实例 + 持续交互**（如拖拽把手）：必须在声明处注释写明"为什么它能常驻、
  实例上限是几"。

撤销用 `will-change: auto`（`NavBar.vue` 的 `.navbar.is-settled .dock` 是范本）。

### W2 · 只允许可合成属性
- 可以：`transform` `translate` `rotate` `scale` `opacity`，`filter`（有代价，见 B7）。
- 不可以：`width` `height` `top/left/right/bottom` `background-position`
  `color` `box-shadow` `margin` `padding` `font-size`。

写不可合成属性等于给浏览器一条"去优化这条布局/重绘路径"的**无效指令**，
唯一实际效果是强制建层、常驻显存。

反例（已修）：`.pill-nav__brand-text { will-change: background-position }`
—— background-position 永远走重绘，这条声明一个像素都没加速。

### W3 · 一个元素只写真正会变的属性
`translate, rotate, transform` 三个同时列出来通常是冗余；写实际会动的那一两个。

### W4 · 已经在跑的动画不需要它
`animation` / `transition` 生效期间，浏览器本来就会为变化属性提层。
给一个正在播 `animation` 的元素再补 will-change，是纯冗余。

---

## 二、blur / backdrop-filter

### B1 · 半径预算
| 场景 | 上限 |
|---|---|
| 常驻 backdrop-filter | **16px** |
| 状态门控（动画/滚动期间才挂） | 24px |
| 静态底图 filter: blur() | 12px |

超过上限后视觉收益递减（人类分辨不出 24px 和 32px 的差别），
而成本按半径的平方涨。

### B2 · 背后没有内容要看见，就不要模糊
元素自身底色 alpha ≥ 0.7 时，backdrop-filter 模糊的是一块已经被盖住的东西 ——
**看不见，但照算**。这种情况给实色，删掉 backdrop-filter。

反例（已修）：`.tile__badge` 底色 `rgba(20,20,22,.58)` 还叠 `blur(10px)`。

### B3 · 面积上限
- backdrop-filter 只用在面积 ≤ 视口 **30%** 的元素上。
- 整屏 / 整栏的模糊用 `filter: blur()` 做**静态底图**（一次栅格化后缓存），
  不要用 backdrop-filter（每次都重读背后像素）。

### B4 · 同屏数量
同一屏同时存活的 backdrop-filter 层 **≤ 4 个**。超了先合并层级，再谈降半径。

### B5 · 不嵌套
一个 backdrop-filter 层内部不得再嵌 backdrop-filter 层。

### B6 · 前缀必须同值
`backdrop-filter` 与 `-webkit-backdrop-filter` 的**值必须完全一致**，标准属性在前。

反例（已修）：`.fp__head::before` 标准属性写 `saturate(1.35)`、
前缀写 `blur(26px) saturate(1.35)` —— 走标准属性的浏览器（Firefox）根本没有模糊。

### B7 · 有收益才常驻
filter / backdrop-filter 若只在换面、切换、展开这类**短时动画**期间才划算，
必须用状态类开关，不得常驻。

反例（已修）：`.face__wash { will-change: filter }` 让八面大卡各留一张常驻滤镜纹理，
为省下换面时 23% 的帧预算，代价是整块大屏永久多吞八张纹理。

### B8 · 死类直接删
没有任何模板引用、或只被"已经退化成实色"的页面引用的玻璃类，连同它的
backdrop-filter 一起删。参数化玻璃走 CSS 变量，不要复制粘贴一串 blur。

---

## 三、落地

1. 改 CSS 前先跑 `npm run audit:css`，看当前基线。
2. 新增 will-change / backdrop-filter 必须能回答三件事：
   为什么需要、实例上限是多少、什么时候撤。
3. audit 的 `ALLOWED` 白名单是**例外登记簿**：加一条必须写理由和实例上限。
   白名单只减不增，除非有实测数据。
