// Plain Mermaid source stays editable in Markdown outside the app.
export const diagramTemplates = new Map([
  ["flowchart", `flowchart LR
  A[收集资料] --> B[整理要点]
  B --> C{需要补充吗}
  C -->|是| A
  C -->|否| D[发布笔记]`],
  ["sequence", `sequenceDiagram
  participant A as 读者
  participant B as 知识库
  participant C as 索引
  A->>B: 搜索关键词
  B->>C: 查找相关页面
  C-->>B: 返回匹配段落
  B-->>A: 显示搜索结果`],
  ["state", `stateDiagram-v2
  direction LR
  [*] --> Draft
  Draft: 草稿
  Review: 审阅中
  Published: 已发布
  Draft --> Review: 提交
  Review --> Draft: 修改
  Review --> Published: 通过
  Published --> [*]`],
  ["timeline", `timeline
  title 杭州一日游
  07时 : 苏堤晨走
  10时 : 龙井问茶
  14时 : 九溪徒步
  18时 : 湖滨日落`],
  ["mindmap", `mindmap
  root((旅行计划))
    行程
      西湖
      灵隐寺
    交通
      高铁
      地铁
    行李
      相机
      雨伞`],
  ["gantt", `gantt
  title 写作计划
  dateFormat YYYY-MM-DD
  axisFormat %m/%d
  section 准备
    收集资料 :a, 2026-04-01, 3d
    拟定提纲 :b, after a, 2d
  section 写作
    起草正文 :c, after b, 4d
    审阅定稿 :after c, 2d`],
  ["pie", `pie showData
  title 旅行预算
  "住宿" : 450
  "交通" : 300
  "餐饮" : 180
  "其他" : 70`],
  ["er", `erDiagram
  SPACE ||--o{ PAGE : contains
  PAGE }o--o{ TAG : has
  SPACE {
    string name
  }
  PAGE {
    string title
    date created
  }
  TAG {
    string label
  }`],
]);
