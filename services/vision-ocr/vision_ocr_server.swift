// Pilotlight · Apple Vision OCR HTTP 服务（macOS 10.15+）
//
// 单进程、零第三方依赖：
//   - Network.framework 提供 TCP 监听；
//   - 本文件自己解析最小 HTTP/1.1（只支持「一次请求一次响应 + Connection: close」）；
//   - Vision 直接吃请求体里的 JPEG/PNG 字节，不落临时文件、不跨进程。
//
// 编译：sh services/vision-ocr/build.sh
// 运行：services/vision-ocr/vision_ocr_server --host 127.0.0.1 --port 8766
//
// 协议见同目录 README.md。

import Foundation
import ImageIO
import Network
import Vision

// MARK: - 配置

struct Options {
    var host = "127.0.0.1"
    var port: UInt16 = 8766
    var maxHeaderBytes = 16 * 1024
    var maxBodyBytes = 8 * 1024 * 1024
    var maxConcurrent = 4
}

func parseOptions(_ args: [String]) -> Options {
    var options = Options()
    var index = 1
    while index < args.count {
        let value = index + 1 < args.count ? args[index + 1] : nil
        switch args[index] {
        case "--host":
            if let value, !value.isEmpty {
                options.host = value
                index += 1
            }
        case "--port":
            if let value, let port = UInt16(value), port > 0 {
                options.port = port
                index += 1
            }
        case "--max-body-mb":
            if let value, let mb = Int(value), mb > 0 {
                options.maxBodyBytes = mb * 1024 * 1024
                index += 1
            }
        case "-h", "--help":
            print(
                """
                用法: vision_ocr_server [--host 127.0.0.1] [--port 8766] [--max-body-mb 8]

                  --host         监听地址，默认只绑回环；对外暴露请自行加鉴权
                  --port         监听端口，默认 8766
                  --max-body-mb  单次请求体上限（MiB），默认 8
                """
            )
            exit(0)
        default:
            logLine("忽略未知参数: \(args[index])")
        }
        index += 1
    }
    return options
}

// MARK: - 日志

func logLine(_ text: String) {
    // stderr 无缓冲，重定向到管道时也能立刻看到
    FileHandle.standardError.write(Data((text + "\n").utf8))
}

// MARK: - 错误

struct OcrFailure: Error {
    let message: String

    init(_ message: String) {
        self.message = message
    }
}

// MARK: - 请求解析

enum ParseOutcome {
    case needMore
    case failure(status: Int, message: String)
    case request(method: String, path: String, body: Data)
}

private let headerTerminator = Data("\r\n\r\n".utf8)

func parseRequest(_ buffer: Data, maxHeader: Int, maxBody: Int) -> ParseOutcome {
    guard let separator = buffer.range(of: headerTerminator) else {
        return buffer.count > maxHeader ? .failure(status: 431, message: "请求头过大") : .needMore
    }

    let head = String(decoding: buffer[buffer.startIndex..<separator.lowerBound], as: UTF8.self)
    let bodyStart = separator.upperBound
    var lines = head.components(separatedBy: "\r\n")

    guard let requestLine = lines.first, !requestLine.isEmpty else {
        return .failure(status: 400, message: "请求行缺失")
    }
    let parts = requestLine.split(separator: " ")
    guard parts.count >= 2 else {
        return .failure(status: 400, message: "请求行格式错误")
    }
    let method = String(parts[0]).uppercased()
    let target = String(parts[1])
    let path = target.split(separator: "?", maxSplits: 1).first.map(String.init) ?? target

    var contentLength = 0
    for line in lines.dropFirst() where !line.isEmpty {
        guard let colon = line.firstIndex(of: ":") else { continue }
        let name = line[line.startIndex..<colon].trimmingCharacters(in: .whitespaces).lowercased()
        guard name == "content-length" else { continue }
        let raw = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        guard let parsed = Int(raw), parsed >= 0 else {
            return .failure(status: 400, message: "Content-Length 非法")
        }
        contentLength = parsed
    }

    if contentLength > maxBody {
        return .failure(status: 413, message: "请求体超过上限 (\(maxBody) 字节)")
    }
    let available = buffer.distance(from: buffer.startIndex, to: bodyStart)
    guard buffer.count - available >= contentLength else {
        // 没有 Content-Length 却已在堆积超量数据，直接拒绝，避免无限缓冲
        return buffer.count > maxBody + maxHeader
            ? .failure(status: 413, message: "请求体超过上限 (\(maxBody) 字节)")
            : .needMore
    }

    let body = buffer.subdata(in: bodyStart..<buffer.index(bodyStart, offsetBy: contentLength))
    lines = []
    return .request(method: method, path: path, body: body)
}

// MARK: - 响应

func describeListenerError(_ error: NWError, host: String, port: UInt16) -> String {
    if case let .posix(code) = error {
        switch code {
        case .EADDRINUSE:
            return "端口 \(port) 已被占用：先停掉占用它的进程，或用 --port 换一个端口"
        case .EACCES:
            return "没有权限绑定 \(host):\(port)：1024 以下端口需要 sudo，或改用高位端口"
        default:
            break
        }
    }
    return "监听 \(host):\(port) 失败：\(error.localizedDescription)"
}

func reasonPhrase(_ status: Int) -> String {    switch status {
    case 200: return "OK"
    case 400: return "Bad Request"
    case 404: return "Not Found"
    case 405: return "Method Not Allowed"
    case 413: return "Payload Too Large"
    case 431: return "Request Header Fields Too Large"
    case 500: return "Internal Server Error"
    default: return "Error"
    }
}

func encodeJson(_ object: Any) -> Data {
    (try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]))
        ?? Data(#"{"ok":false,"error":"encode failed"}"#.utf8)
}

// MARK: - Vision 识别

final class OcrEngine {
    private let semaphore: DispatchSemaphore

    init(maxConcurrent: Int) {
        semaphore = DispatchSemaphore(value: max(1, maxConcurrent))
    }

    /// 在受控并发下识别一帧图片；调用方负责等待结果。
    func recognize(_ data: Data) throws -> [[String: Any]] {
        semaphore.wait()
        defer { semaphore.signal() }
        return try recognizeNow(data)
    }

    private func recognizeNow(_ data: Data) throws -> [[String: Any]] {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
            throw OcrFailure("无法解码图片：请求体需为 JPEG 或 PNG 字节")
        }
        let properties = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]) ?? [:]
        guard let rawWidth = number(properties[kCGImagePropertyPixelWidth]),
            let rawHeight = number(properties[kCGImagePropertyPixelHeight]),
            rawWidth > 0, rawHeight > 0
        else {
            throw OcrFailure("无法读取图片尺寸")
        }

        // EXIF 旋转 90°/270° 时，Vision 的 boundingBox 基于旋转后的图像
        let orientationRaw = UInt32(number(properties[kCGImagePropertyOrientation]) ?? 1)
        let orientation = CGImagePropertyOrientation(rawValue: orientationRaw) ?? .up
        let rotated = orientation.rawValue >= 5
        let width = CGFloat(rotated ? rawHeight : rawWidth)
        let height = CGFloat(rotated ? rawWidth : rawHeight)

        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = ["zh-Hans", "en-US"]

        let handler = VNImageRequestHandler(data: data, orientation: orientation, options: [:])
        do {
            try handler.perform([request])
        } catch {
            throw OcrFailure("Vision 识别失败：\(error.localizedDescription)")
        }

        var nodes: [[String: Any]] = []
        for observation in request.results ?? [] {
            guard let candidate = observation.topCandidates(1).first else { continue }
            let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if text.isEmpty { continue }
            let box = observation.boundingBox
            let left = box.origin.x * width
            let top = (1 - box.origin.y - box.height) * height
            nodes.append([
                "text": text,
                "bounds": [
                    Int(left.rounded()),
                    Int(top.rounded()),
                    Int((left + box.width * width).rounded()),
                    Int((top + box.height * height).rounded()),
                ],
                "score": Double(candidate.confidence),
            ])
        }
        return nodes
    }

    private func number(_ value: Any?) -> Int? {
        if let value = value as? Int { return value }
        if let value = value as? NSNumber { return value.intValue }
        return nil
    }
}

// MARK: - HTTP 服务

final class OcrServer {
    private let options: Options
    private let engine: OcrEngine
    private let ioQueue = DispatchQueue(label: "pilotlight.ocr.io", attributes: .concurrent)
    private let workQueue = DispatchQueue(label: "pilotlight.ocr.work", attributes: .concurrent)

    private var listener: NWListener?

    init(options: Options) {
        self.options = options
        engine = OcrEngine(maxConcurrent: options.maxConcurrent)
    }

    func start() throws {
        guard let port = NWEndpoint.Port(rawValue: options.port) else {
            throw OcrFailure("端口非法: \(options.port)")
        }
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        // 只绑指定地址（默认回环），不监听 0.0.0.0
        parameters.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(options.host), port: port)

        let listener = try NWListener(using: parameters)
        listener.stateUpdateHandler = { state in
            switch state {
            case .ready:
                print("Apple Vision OCR 已启动: http://\(self.options.host):\(self.options.port)/ocr")
                fflush(stdout)
            case let .failed(error):
                logLine(describeListenerError(error, host: self.options.host, port: self.options.port))
                exit(1)
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        listener.start(queue: ioQueue)
        self.listener = listener
    }

    func stop() {
        listener?.cancel()
        listener = nil
        print("已停止")
        fflush(stdout)
    }

    // MARK: 连接

    private func accept(_ connection: NWConnection) {
        let readTimeout = DispatchWorkItem {
            connection.cancel()
        }
        ioQueue.asyncAfter(deadline: .now() + .seconds(30), execute: readTimeout)
        connection.start(queue: ioQueue)
        receive(connection, buffer: Data(), readTimeout: readTimeout)
    }

    private func receive(_ connection: NWConnection, buffer: Data, readTimeout: DispatchWorkItem) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) {
            [weak self] chunk, _, isComplete, error in
            guard let self else {
                readTimeout.cancel()
                connection.cancel()
                return
            }
            if error != nil {
                readTimeout.cancel()
                connection.cancel()
                return
            }
            var buffer = buffer
            if let chunk {
                buffer.append(chunk)
            }
            switch parseRequest(
                buffer, maxHeader: self.options.maxHeaderBytes, maxBody: self.options.maxBodyBytes)
            {
            case .needMore:
                if isComplete {
                    readTimeout.cancel()
                    self.respond(connection, status: 400, json: self.errorBody("请求不完整"))
                } else {
                    self.receive(connection, buffer: buffer, readTimeout: readTimeout)
                }
            case let .failure(status, message):
                readTimeout.cancel()
                self.respond(connection, status: status, json: self.errorBody(message))
            case let .request(method, path, body):
                readTimeout.cancel()
                self.route(connection, method: method, path: path, body: body)
            }
        }
    }

    private func route(_ connection: NWConnection, method: String, path: String, body: Data) {
        switch (method, path) {
        case ("GET", "/healthz"):
            logLine("GET /healthz 200")
            respond(
                connection, status: 200,
                json: ["ok": true, "backend": "macos-vision", "via": "swift", "mode": "http"])
        case ("POST", "/ocr"):
            guard !body.isEmpty else {
                respond(connection, status: 400, json: errorBody("请求体为空"))
                return
            }
            recognize(connection, body: body)
        default:
            logLine("\(method) \(path) 404")
            respond(connection, status: 404, json: errorBody("not found"))
        }
    }

    private func recognize(_ connection: NWConnection, body: Data) {
        let started = DispatchTime.now().uptimeNanoseconds
        workQueue.async { [weak self] in
            guard let self else {
                connection.cancel()
                return
            }
            do {
                let nodes = try self.engine.recognize(body)
                let elapsed = (DispatchTime.now().uptimeNanoseconds - started) / 1_000_000
                logLine("POST /ocr 200 \(nodes.count) 节点 \(elapsed)ms")
                self.respond(connection, status: 200, json: ["nodes": nodes])
            } catch {
                let message = (error as? OcrFailure)?.message ?? error.localizedDescription
                logLine("POST /ocr 500 \(message)")
                self.respond(connection, status: 500, json: self.errorBody(message))
            }
        }
    }

    // MARK: 写响应

    private func errorBody(_ message: String) -> [String: Any] {
        ["ok": false, "error": message]
    }

    private func respond(_ connection: NWConnection, status: Int, json: [String: Any]) {
        let body = encodeJson(json)
        var head = "HTTP/1.1 \(status) \(reasonPhrase(status))\r\n"
        head += "Content-Type: application/json; charset=utf-8\r\n"
        head += "Content-Length: \(body.count)\r\n"
        head += "Cache-Control: no-store\r\n"
        head += "Connection: close\r\n\r\n"
        var payload = Data(head.utf8)
        payload.append(body)
        // isComplete: true + 在 completion 里 cancel，保证字节真的发完
        connection.send(
            content: payload, contentContext: .finalMessage, isComplete: true,
            completion: .contentProcessed { _ in
                connection.cancel()
            })
    }
}

// MARK: - 入口

let options = parseOptions(CommandLine.arguments)
let server = OcrServer(options: options)

do {
    try server.start()
} catch {
    logLine("启动失败：\((error as? OcrFailure)?.message ?? error.localizedDescription)")
    exit(1)
}

var signalSources: [DispatchSourceSignal] = []
for signalNumber in [SIGINT, SIGTERM] {
    signal(signalNumber, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
    source.setEventHandler {
        server.stop()
        exit(0)
    }
    source.resume()
    signalSources.append(source)
}

dispatchMain()
