// app/native/iap-bridge.swift — Apple StoreKit 2 consumable IAP bridge (BEL-499).
// Finish only after JS confirms bt-iap-verify HTTP 200.

#if !CHINA
import Foundation
import StoreKit
import WebKit

@available(iOS 15.0, macOS 12.0, *)
final class MTIapBridge: NSObject, WKScriptMessageHandler {
    static let shared = MTIapBridge()
    private weak var webView: WKWebView?
    private var updatesTask: Task<Void, Never>?
    private var cachedProducts: [String: Product] = [:]
    private var pendingTransactions: [String: StoreKit.Transaction] = [:]
    private var attached = false

    static func isSupportedChannel() -> Bool {
        #if os(macOS)
        if (Bundle.main.object(forInfoDictionaryKey: "MTDistributionChannel") as? String) == "direct" {
            return false
        }
        #endif
        return true
    }

    static func attach(_ view: WKWebView) {
        guard isSupportedChannel() else { return }
        shared.webView = view
        if !shared.attached {
            shared.attached = true
            view.configuration.userContentController.add(shared, name: "mtIap")
            shared.startTransactionUpdatesListener()
        }
    }

    private func startTransactionUpdatesListener() {
        updatesTask?.cancel()
        updatesTask = Task.detached(priority: .background) { [weak self] in
            for await result in StoreKit.Transaction.updates {
                guard let self = self else { return }
                await self.handleVerificationResult(result, fromUpdate: true)
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "mtIap", let body = message.body as? [String: Any] else { return }
        let action = (body["action"] as? String) ?? ""
        switch action {
        case "products":
            let ids = (body["ids"] as? [String]) ?? []
            Task { await self.loadProducts(ids: ids) }
        case "purchase":
            let productId = (body["productId"] as? String) ?? ""
            let accountToken = (body["appAccountToken"] as? String) ?? ""
            Task { await self.purchase(productId: productId, appAccountToken: accountToken) }
        case "finish":
            let txId = (body["transactionId"] as? String) ?? ""
            Task { await self.finishTransaction(transactionId: txId) }
        case "sync_unfinished":
            Task { await self.syncUnfinished() }
        default:
            break
        }
    }

    private func loadProducts(ids: [String]) async {
        guard !ids.isEmpty else {
            deliver(["type": "products", "products": []])
            return
        }
        do {
            let list = try await Product.products(for: Set(ids))
            var out: [[String: Any]] = []
            for p in list {
                cachedProducts[p.id] = p
                out.append([
                    "id": p.id,
                    "displayPrice": p.displayPrice,
                    "displayName": p.displayName,
                    "description": p.description,
                ])
            }
            deliver(["type": "products", "products": out])
        } catch {
            deliver(["type": "products_error", "message": error.localizedDescription])
        }
    }

    private func purchase(productId: String, appAccountToken: String) async {
        guard !productId.isEmpty else {
            deliver(["type": "error", "code": "missing_product", "productId": productId])
            return
        }
        do {
            let product: Product
            if let cached = cachedProducts[productId] {
                product = cached
            } else {
                let fetched = try await Product.products(for: [productId])
                guard let first = fetched.first else {
                    deliver(["type": "error", "code": "product_not_found", "productId": productId])
                    return
                }
                cachedProducts[first.id] = first
                product = first
            }

            var options: Set<Product.PurchaseOption> = []
            if let uuid = UUID(uuidString: appAccountToken) {
                options.insert(.appAccountToken(uuid))
            }

            let result = try await product.purchase(options: options)
            switch result {
            case .success(let verification):
                await handleVerificationResult(verification, fromUpdate: false)
            case .userCancelled:
                deliver(["type": "cancelled", "productId": productId])
            case .pending:
                deliver(["type": "pending", "productId": productId])
            @unknown default:
                deliver(["type": "error", "code": "unknown_purchase_result", "productId": productId])
            }
        } catch {
            deliver(["type": "error", "code": "purchase_failed", "productId": productId, "message": error.localizedDescription])
        }
    }

    private func handleVerificationResult(_ verification: VerificationResult<StoreKit.Transaction>, fromUpdate: Bool) async {
        switch verification {
        case .verified(let tx):
            let txId = String(tx.id)
            pendingTransactions[txId] = tx
            deliver([
                "type": "purchased",
                "productId": tx.productID,
                "transactionId": txId,
                "originalTransactionId": String(tx.originalID),
                "jws": verification.jwsRepresentation,
                "unfinished": fromUpdate,
            ])
        case .unverified(_, let err):
            deliver([
                "type": "error",
                "code": "unverified",
                "message": err.localizedDescription,
            ])
        }
    }

    private func finishTransaction(transactionId: String) async {
        guard !transactionId.isEmpty else { return }
        if let tx = pendingTransactions.removeValue(forKey: transactionId) {
            await tx.finish()
            deliver(["type": "finished", "transactionId": transactionId])
            return
        }
        for await result in StoreKit.Transaction.unfinished {
            if case .verified(let tx) = result, String(tx.id) == transactionId {
                await tx.finish()
                deliver(["type": "finished", "transactionId": transactionId])
                return
            }
        }
    }

    private func syncUnfinished() async {
        for await result in StoreKit.Transaction.unfinished {
            await handleVerificationResult(result, fromUpdate: true)
        }
    }

    private func deliver(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "if (typeof window.__mtIapEvent === 'function') { window.__mtIapEvent(\(json)); }"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}
#endif
