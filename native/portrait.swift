// Emits one neutral, opaque head-and-shoulders PNG. No source paths or face templates are stored.
import Foundation
import Vision
import CoreImage
import ImageIO

func stop(_ reason: String) -> Never {
    FileHandle.standardError.write(Data(reason.utf8))
    exit(2)
}

@available(macOS 12, *)
func portrait(_ url: URL, tight: Bool) throws -> Data {
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: 3072,
        kCGImageSourceCreateThumbnailWithTransform: true
    ]
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let photo = CGImageSourceCreateThumbnailAtIndex(src, 0, options as CFDictionary)
    else { stop("invalid") }

    let faceRequest = VNDetectFaceRectanglesRequest()
    let maskRequest = VNGeneratePersonSegmentationRequest()
    maskRequest.qualityLevel = .accurate
    maskRequest.outputPixelFormat = kCVPixelFormatType_OneComponent8
    let handler = VNImageRequestHandler(cgImage: photo, options: [:])
    try handler.perform([faceRequest])
    let faces = (faceRequest.results ?? []).filter { $0.confidence >= 0.65 }
    guard faces.count < 2 else { stop("multiple") }
    guard let face = faces.first else { stop("missing") }
    let w = CGFloat(photo.width), h = CGFloat(photo.height)
    let box = face.boundingBox.applying(CGAffineTransform(scaleX: w, y: h))
    guard min(box.width, box.height) >= 72 else { stop("small") }

    try handler.perform([maskRequest])
    guard let buf = maskRequest.results?.first?.pixelBuffer else { stop("mask") }
    let original = CIImage(cgImage: photo)
    let raw = CIImage(cvPixelBuffer: buf)
    let mask = raw.transformed(by: CGAffineTransform(scaleX: w / raw.extent.width, y: h / raw.extent.height))
    let side = min(w, h, max(box.width * 1.87, box.height * 1.83))
    let width = (side * (tight ? 0.92 : 1)).rounded(.down)
    let height = (side * (tight ? 0.87 : 1)).rounded(.down)
    let x = max(0, min(w - width, box.midX - width * 0.5)).rounded()
    let y = max(0, min(h - height, box.midY + box.height * 1.077 - height)).rounded()
    let crop = CGRect(x: x, y: y, width: width, height: height)
    guard crop.contains(box) else { stop("small") }

    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    let gray = CIImage(color: CIColor(red: 0.70, green: 0.70, blue: 0.70)).cropped(to: original.extent)
    let image = original.applyingFilter("CIBlendWithMask", parameters: [
        kCIInputBackgroundImageKey: gray, kCIInputMaskImageKey: mask
    ]).cropped(to: crop)
    // Preserve the crop without creating alpha fringes against a generator's black canvas.
    let normalized = image.transformed(by: CGAffineTransform(translationX: -x, y: -y))
    let scale = min(1, 896 / width)
    let result = normalized.clampedToExtent().applyingFilter("CILanczosScaleTransform", parameters: [
        kCIInputScaleKey: scale, kCIInputAspectRatioKey: 1
    ]).cropped(to: CGRect(x: 0, y: 0, width: floor(width * scale), height: floor(height * scale)))
    guard let data = CIContext().pngRepresentation(of: result, format: .RGBA8, colorSpace: space)
    else { stop("mask") }
    return data
}

guard CommandLine.arguments.count == 3 else { stop("invalid") }
if #available(macOS 12, *) {
    do {
        let data = try portrait(URL(fileURLWithPath: CommandLine.arguments[1]), tight: CommandLine.arguments[2] == "tight")
        FileHandle.standardOutput.write(data)
    } catch {
        stop("mask")
    }
} else { stop("unsupported") }
