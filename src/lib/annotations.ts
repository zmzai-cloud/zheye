export type AnnotationStyleId =
  | "yellow"
  | "green"
  | "blue"
  | "pink"
  | "underline"
  | "wavy"
  | "double"
  | "strike"
  | "box"
  | "circle"
  | "note"
  | "ink";

export interface AnnotationStyle {
  id: AnnotationStyleId;
  label: string;
  color: string;
}

/** 12 hand-drawn annotation styles shared by the selection toolbar and markup. */
export const ANNOTATION_STYLES: AnnotationStyle[] = [
  { id: "yellow", label: "黄色荧光", color: "#f2d76b" },
  { id: "green", label: "绿色荧光", color: "#9fd7a5" },
  { id: "blue", label: "蓝色荧光", color: "#9ec5f0" },
  { id: "pink", label: "粉色荧光", color: "#f0b4c8" },
  { id: "underline", label: "直线下划线", color: "#3f7fbf" },
  { id: "wavy", label: "波浪线", color: "#c0603f" },
  { id: "double", label: "双下划线", color: "#5f5fc4" },
  { id: "strike", label: "删除线", color: "#8a5a44" },
  { id: "box", label: "方框", color: "#4f7a64" },
  { id: "circle", label: "圆圈", color: "#b06a2c" },
  { id: "note", label: "旁注", color: "#7a5ea8" },
  { id: "ink", label: "手写墨迹", color: "#2f3a45" },
];

export function isAnnotationStyle(value: string): value is AnnotationStyleId {
  return ANNOTATION_STYLES.some((style) => style.id === value);
}

export function annotationStyleLabel(value: string): string {
  return ANNOTATION_STYLES.find((style) => style.id === value)?.label ?? value;
}
