// Minimal typings for the parts of clipper-lib (Clipper 6, JS port) used by diffWorker.ts.
declare module 'clipper-lib' {
  namespace ClipperLib {
    interface IntPoint { X: number; Y: number }
    type Path = IntPoint[];
    enum PolyType { ptSubject = 0, ptClip = 1 }
    enum ClipType { ctIntersection = 0, ctUnion = 1, ctDifference = 2, ctXor = 3 }
    enum PolyFillType { pftEvenOdd = 0, pftNonZero = 1, pftPositive = 2, pftNegative = 3 }
    class PolyNode {
      Childs(): PolyNode[];
      Contour(): Path;
      IsHole(): boolean;
    }
    class PolyTree extends PolyNode {}
    class Clipper {
      AddPaths(paths: Path[], polyType: PolyType, closed: boolean): boolean;
      Execute(clipType: ClipType, solution: PolyTree, subjFill: PolyFillType, clipFill: PolyFillType): boolean;
      static Orientation(path: Path): boolean;
      static Area(path: Path): number;
    }
  }
  export default ClipperLib;
}
