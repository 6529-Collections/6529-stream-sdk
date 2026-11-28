// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import { console2 } from "forge-std/console2.sol";
import { ISplitWallet } from "src/economics/interfaces/ISplitWallet.sol";
import { IReleaseVerifier } from "src/economics/interfaces/IReleaseVerifier.sol";
import { IndependentStreamDeployer } from "src/independent/IndependentStreamDeployer.sol";
import { IContentStore } from "src/interfaces/IContentStore.sol";
import { IIndependentStream } from "src/interfaces/IIndependentStream.sol";
import { IIndependentStreamRegistry } from "src/interfaces/IIndependentStreamRegistry.sol";
import { Role, Statement } from "src/interfaces/IStatementLog.sol";
import { WorkPowers } from "src/interfaces/IWorkPowers.sol";
import { Core, Facts, Slots } from "src/interfaces/core/CoreTypes.sol";
import { FileRole, MediaFile } from "src/interfaces/types/ContentTypes.sol";
import {
    CURRENCY_DEFAULT,
    CURRENCY_ETH,
    PRODUCT_EDITIONS,
    PRODUCT_INDEPENDENT,
    PRODUCT_STREAM
} from "src/interfaces/types/EconomicsTypes.sol";
import { HASH_SHA256, HashRef } from "src/interfaces/types/HashRef.sol";
import { ArtistIdentity } from "src/interfaces/types/IdentityTypes.sol";
import {
    EditionTerms,
    License,
    MoveAuthorization,
    PackageItem,
    Party,
    PartyAcceptance,
    PartyRole,
    SaleTerms,
    StreamMintRequest
} from "src/interfaces/types/PackageTypes.sol";
import { SaleKind } from "src/interfaces/types/SaleTypes.sol";
import { StatementKinds } from "src/interfaces/types/StatementKinds.sol";
import { Typehashes } from "src/interfaces/types/Typehashes.sol";
import { StreamHashing } from "src/interfaces/types/StreamHashing.sol";
import { RecordFlowsBase } from "../integration/RecordFlowsBase.sol";

/// @notice Test vectors for the TypeScript library in 6529-Collections/6529-stream-sdk: every
///         hash and signed message the contracts check, produced by the contracts themselves on
///         the deployed test stack, and printed one value per line.
/// @dev Run `forge test --match-path test/sdk/SdkVectors.t.sol -vv` and feed the output to the
///      SDK's `scripts/make-vectors.mjs`. Each line is `SDKVEC <path> <type> <value>`.
///      Signers are test keys derived from a label, as forge's `makeAddrAndKey` does:
///      `uint256(keccak256(bytes(label)))`. A signed message is a vector only after the real
///      contract accepted it, or its digest came from the contract's own view function.
contract SdkVectorsTest is RecordFlowsBase {
    string internal constant ARTIST = "sdk vector artist";
    string internal constant COLLABORATOR = "sdk vector collaborator";
    string internal constant COLLECTOR = "sdk vector collector";
    string internal constant CURATION_SIGNER = "curation signer 1";

    address internal artist;
    address internal collaborator;
    address internal collector;

    function setUp() public override {
        super.setUp();
        artist = _actor(ARTIST);
        collaborator = _actor(COLLABORATOR);
        collector = _actor(COLLECTOR);
        _b("env.chainId", "uint", vm.toString(block.chainid));
    }

    // ------------------------------------------------------------------ printing

    function _b(string memory path, string memory kind, string memory value) internal pure {
        console2.log(string.concat("SDKVEC ", path, " ", kind, " ", value));
    }

    function _h(string memory path, bytes32 v) internal pure {
        _b(path, "hex", vm.toString(v));
    }

    function _x(string memory path, bytes memory v) internal pure {
        _b(path, "hex", vm.toString(v));
    }

    function _u(string memory path, uint256 v) internal pure {
        _b(path, "uint", vm.toString(v));
    }

    function _a(string memory path, address v) internal pure {
        _b(path, "hex", vm.toString(v));
    }

    function _s(string memory path, string memory v) internal pure {
        _b(path, "str", vm.toString(bytes(v)));
    }

    function _p(string memory group, uint256 index, string memory field)
        internal
        pure
        returns (string memory)
    {
        return string.concat(group, ".", vm.toString(index), ".", field);
    }

    function _hashes(string memory path, bytes32[] memory list) internal pure {
        _u(string.concat(path, ".length"), list.length);
        for (uint256 i; i < list.length; ++i) {
            _h(string.concat(path, ".", vm.toString(i)), list[i]);
        }
    }

    // ------------------------------------------------------------------ constants

    function test_Vectors_Constants() public view {
        _h("constants.PACKAGE_ITEM_DOMAIN", StreamHashing.PACKAGE_ITEM_DOMAIN);
        _h("constants.MEDIA_DOMAIN", StreamHashing.MEDIA_DOMAIN);
        _h("constants.CC0_LICENSE_KEY", StreamHashing.CC0_LICENSE_KEY);
        _h("constants.SALE_KIND_ENGLISH_AUCTION", SaleKind.ENGLISH_AUCTION);
        _h("constants.SALE_KIND_UNIFORM_AUCTION", SaleKind.UNIFORM_AUCTION);
        _h("constants.PRODUCT_STREAM", PRODUCT_STREAM);
        _h("constants.PRODUCT_EDITIONS", PRODUCT_EDITIONS);
        _h("constants.PRODUCT_INDEPENDENT", PRODUCT_INDEPENDENT);
        _a("constants.CURRENCY_ETH", CURRENCY_ETH);
        _a("constants.CURRENCY_DEFAULT", CURRENCY_DEFAULT);
        _h("constants.SLOT_RENDERER", Slots.RENDERER);
        _h("typehashes.MOVE_TO_STREAM", Typehashes.MOVE_TO_STREAM);
        _h("typehashes.PACKAGE_ACCEPTANCE", Typehashes.PACKAGE_ACCEPTANCE);
        _h("typehashes.PACKAGE_APPROVAL", Typehashes.PACKAGE_APPROVAL);
        _h("typehashes.IDENTITY_CHANGE", Typehashes.IDENTITY_CHANGE);
        _h("typehashes.REPLACEMENT_ACCEPTANCE", Typehashes.REPLACEMENT_ACCEPTANCE);
        _h("typehashes.ACCOUNT_CONSENT", Typehashes.ACCOUNT_CONSENT);
        _h("typehashes.ARTIST_REGISTRATION", Typehashes.ARTIST_REGISTRATION);
        _h("typehashes.RELICENSE", rules.RELICENSE_TYPEHASH());
        _h("typehashes.ROYALTY_RATE_CHANGE", rules.ROYALTY_RATE_TYPEHASH());
        _h("typehashes.RENOUNCE_POWERS", rules.RENOUNCE_POWERS_TYPEHASH());
        _h("typehashes.RELEASE_AUTHORIZATION", ledger.RELEASE_TYPEHASH());
        // Each deployed contract's own EIP-712 domain (EIP-5267), not a constant of the source.
        _domain("domains.packageRegistry", address(registry));
        _domain("domains.curationVerifier", address(verifier));
        _domain("domains.accounts", address(accounts));
        _domain("domains.workRules", address(rules));
        _domain("domains.splitLedger", address(ledger));
        _domain("domains.statementLog", address(statements));
    }

    function _domain(string memory path, address target) internal view {
        (, string memory name, string memory version,,,,) = IERC5267Like(target).eip712Domain();
        _s(string.concat(path, ".name"), name);
        _s(string.concat(path, ".version"), version);
    }

    // ------------------------------------------------------------------ items

    function _media(uint256 n, bytes32 salt) internal pure returns (MediaFile[] memory media) {
        media = new MediaFile[](n);
        for (uint256 i; i < n; ++i) {
            media[i] = MediaFile(
                keccak256(abi.encode("sdk file", salt, i)),
                sha256(abi.encode("sdk bytes", salt, i)),
                uint8(i == 0 ? 0 : (i == 1 ? 1 : 2))
            );
        }
    }

    function _plain(bytes32 salt, uint256 mediaCount)
        internal
        view
        returns (PackageItem memory item, MediaFile[] memory media)
    {
        media = _media(mediaCount, salt);
        item = _item(
            artist, collectionId, media[0].sha256Hash, media, keccak256(abi.encode("rec", salt))
        );
    }

    function _emitItem(uint256 i, PackageItem memory item) internal pure {
        _x(_p("items", i, "encoded"), abi.encode(item));
        _h(_p("items", i, "itemHash"), StreamHashing.itemHash(item));
        _h(_p("items", i, "leaf"), StreamHashing.leaf(StreamHashing.itemHash(item)));
    }

    function test_Vectors_Items() public view {
        // 0: an original by one artist.
        (PackageItem memory item,) = _plain("a", 1);
        _emitItem(0, item);

        // 1: an edition master with a cap of 25.
        (item,) = _plain("b", 2);
        item.kind = 1;
        item.edition = EditionTerms(25, CURRENCY_ETH, SaleKind.UNIFORM_AUCTION, "");
        _emitItem(1, item);

        // 2: an uncapped master with a collaborator paid at a fixed address, another license.
        (item,) = _plain("c", 3);
        item.kind = 1;
        item.edition = EditionTerms(0, CURRENCY_ETH, SaleKind.UNIFORM_AUCTION, "");
        item.parties = new Party[](2);
        item.parties[0] = Party(artist, uint8(PartyRole.ARTIST));
        item.parties[1] = Party(collaborator, uint8(PartyRole.COLLABORATOR));
        item.payees = new ISplitWallet.Payee[](2);
        item.payees[0] = ISplitWallet.Payee(0, collaborator, 20_000);
        item.payees[1] = ISplitWallet.Payee(uint256(uint160(artist)), address(0), 80_000);
        item.license = License("LicenseRef-6529-Custom", keccak256("custom license text"));
        _emitItem(2, item);

        // 3: values a decoder must carry unchanged: an artist seed, the default currency,
        //    non-empty parameters, a kind and a role no enum names yet, the largest collection.
        (item,) = _plain("d", 1);
        item.kind = 7;
        item.collectionId = type(uint32).max;
        item.seedPolicy = 1;
        item.seed = keccak256("artist seed");
        item.sale = SaleTerms(SaleKind.ENGLISH_AUCTION, CURRENCY_DEFAULT, hex"0102");
        item.edition = EditionTerms(
            type(uint32).max, CURRENCY_DEFAULT, keccak256("A_LATER_KIND"), hex"deadbeef"
        );
        item.parties = new Party[](3);
        item.parties[0] = Party(artist, 0);
        item.parties[1] = Party(collaborator, 1);
        item.parties[2] = Party(collector, 9);
        _emitItem(3, item);
    }

    function test_Vectors_Media() public pure {
        for (uint256 n = 1; n <= 3; ++n) {
            MediaFile[] memory media = _media(n, bytes32(n));
            _x(_p("media", n - 1, "encoded"), abi.encode(media));
            _h(_p("media", n - 1, "mediaHash"), StreamHashing.mediaHash(media));
        }
    }

    function test_Vectors_LicenseKeys() public pure {
        string[4] memory ids = ["CC0-1.0", "cc0-1.0", "LicenseRef-6529-Custom", "MIT"];
        for (uint256 i; i < ids.length; ++i) {
            _s(_p("licenseKeys", i, "spdxId"), ids[i]);
            _h(_p("licenseKeys", i, "key"), StreamHashing.licenseKey(ids[i]));
        }
    }

    // ------------------------------------------------------------------ package trees

    /// @dev The OpenZeppelin `StandardMerkleTree` layout `StreamHashing` names: leaves sorted
    ///      ascending, placed at the end of a `2n - 1` array, each parent the sorted-pair hash
    ///      of its two children.
    function _tree(bytes32[] memory leaves) internal pure returns (bytes32[] memory tree) {
        uint256 n = leaves.length;
        for (uint256 i = 1; i < n; ++i) {
            bytes32 key = leaves[i];
            uint256 j = i;
            while (j > 0 && leaves[j - 1] > key) {
                leaves[j] = leaves[j - 1];
                --j;
            }
            leaves[j] = key;
        }
        tree = new bytes32[](2 * n - 1);
        for (uint256 i; i < n; ++i) {
            tree[tree.length - 1 - i] = leaves[i];
        }
        for (uint256 i = tree.length - n; i > 0; --i) {
            bytes32 l = tree[2 * i - 1];
            bytes32 r = tree[2 * i];
            tree[i - 1] = l < r ? keccak256(abi.encode(l, r)) : keccak256(abi.encode(r, l));
        }
    }

    function _treeProof(bytes32[] memory tree, bytes32 leaf_)
        internal
        pure
        returns (bytes32[] memory proof)
    {
        uint256 index = type(uint256).max;
        for (uint256 i; i < tree.length; ++i) {
            if (tree[i] == leaf_) index = i;
        }
        require(index != type(uint256).max, "leaf not in tree");
        bytes32[] memory path = new bytes32[](64);
        uint256 n;
        while (index > 0) {
            path[n++] = tree[index % 2 == 0 ? index - 1 : index + 1];
            index = (index - 1) / 2;
        }
        proof = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            proof[i] = path[i];
        }
    }

    function _stdRoot(bytes32[] memory itemHashes) internal pure returns (bytes32[] memory tree) {
        bytes32[] memory leaves = new bytes32[](itemHashes.length);
        for (uint256 i; i < leaves.length; ++i) {
            leaves[i] = StreamHashing.leaf(itemHashes[i]);
        }
        tree = _tree(leaves);
    }

    function test_Vectors_Packages() public pure {
        uint8[7] memory sizes = [1, 2, 3, 4, 5, 8, 13];
        for (uint256 s; s < sizes.length; ++s) {
            bytes32[] memory itemHashes = new bytes32[](sizes[s]);
            for (uint256 i; i < itemHashes.length; ++i) {
                itemHashes[i] = keccak256(abi.encode("sdk item", sizes[s], i));
            }
            bytes32[] memory tree = _stdRoot(itemHashes);
            _hashes(_p("packages", s, "itemHashes"), itemHashes);
            _h(_p("packages", s, "root"), tree[0]);
            for (uint256 i; i < itemHashes.length; ++i) {
                bytes32[] memory proof = _treeProof(tree, StreamHashing.leaf(itemHashes[i]));
                assertTrue(StreamHashing.isItem(proof, tree[0], itemHashes[i]), "proof");
                _hashes(string.concat(_p("packages", s, "proofs"), ".", vm.toString(i)), proof);
            }
        }
    }

    // ------------------------------------------------------------------ content store

    /// @dev Byte `i` of the vector file is `uint8(i * 31 + 7)`.
    function _pattern(uint256 length) internal pure returns (bytes memory data) {
        data = new bytes(length);
        for (uint256 i; i < length; ++i) {
            // forge-lint: disable-next-line(unsafe-typecast)
            data[i] = bytes1(uint8(i * 31 + 7));
        }
    }

    function test_Vectors_Content() public {
        uint256 size = store.CHUNK_SIZE();
        _u("content.chunkSize", size);
        uint256[4] memory lengths = [uint256(1), size, size + 1, 2 * size + 10];
        string[4] memory mimes = ["image/png", "application/json", "text/html", "image/svg+xml"];
        for (uint256 i; i < lengths.length; ++i) {
            bytes memory data = _pattern(lengths[i]);
            bytes32[] memory hashes = _chunkHashes(data);
            bytes32 sha = sha256(data);
            bytes32 fileId = store.manifestId(hashes, data.length, 0, mimes[i], sha);
            assertEq(_upload(data, IContentStore.Encoding.Identity, mimes[i], sha), fileId);
            assertEq(store.read(fileId, 0, data.length), data, "read back");
            _u(_p("content.files", i, "length"), data.length);
            _s(_p("content.files", i, "mimeType"), mimes[i]);
            _u(_p("content.files", i, "encoding"), 0);
            _h(_p("content.files", i, "sha256"), sha);
            _hashes(_p("content.files", i, "chunkHashes"), hashes);
            _h(_p("content.files", i, "fileId"), fileId);
        }
        // The same manifest under another encoding is another file.
        bytes32[] memory one = new bytes32[](1);
        one[0] = keccak256("chunk");
        for (uint8 encoding; encoding < 4; ++encoding) {
            _u(_p("content.manifests", encoding, "encoding"), encoding);
            _h(
                _p("content.manifests", encoding, "fileId"),
                store.manifestId(one, 5, encoding, "text/plain", sha256("chunk"))
            );
        }
        _h("content.manifestChunk", one[0]);
        _h("content.manifestSha256", sha256("chunk"));
    }

    // ------------------------------------------------------------------ identifiers

    function test_Vectors_Ids() public view {
        address token = address(0x1111111111111111111111111111111111111111);
        address partner = address(0x2222222222222222222222222222222222222222);
        _a("ids.token", token);
        _a("ids.partner", partner);
        _h("ids.saleId", bytes32(auction.saleIdOf(token, 42)));
        _h("ids.editionSaleId", bytes32(editionLens.saleIdOf(token, 42)));
        _h("ids.subjectKey", statements.subjectKey(token, 42));
        _h(
            "ids.listingSubject721",
            independentStream.listingSubject(
                token, IIndependentStreamRegistry.Form.ERC721, address(0), 10_000, 1_900_000_000
            )
        );
        _h(
            "ids.listingSubject1155",
            independentStream.listingSubject(
                token, IIndependentStreamRegistry.Form.ERC1155, partner, 7_500, 1_900_000_001
            )
        );
        _h("ids.independentConsent", Core.independentConsent(keccak256("item"), 5_000));
        _h("ids.independentConsentItem", keccak256("item"));
    }

    // ------------------------------------------------------------------ the curated path

    struct Curated {
        Work[] works;
        bytes32[] tree;
        bytes32 root;
    }

    function _curatedPackage() internal returns (Curated memory c) {
        c.works = new Work[](3);
        c.works[0] = _work(artist, collectionId);
        c.works[1] = _asMaster(_work(artist, collectionId), 25);
        c.works[2] = _withCollaboratorSorted(_work(artist, collectionId), collaborator, 30_000);
        bytes32[] memory itemHashes = new bytes32[](3);
        for (uint256 i; i < 3; ++i) {
            itemHashes[i] = StreamHashing.itemHash(c.works[i].item);
        }
        c.tree = _stdRoot(itemHashes);
        c.root = c.tree[0];
    }

    function _proofIn(Curated memory c, uint256 index) internal pure returns (bytes32[] memory) {
        return _treeProof(c.tree, StreamHashing.leaf(StreamHashing.itemHash(c.works[index].item)));
    }

    function _acceptVector(string memory path, bytes32 root, address account, string memory label)
        internal
    {
        PartyAcceptance memory a = PartyAcceptance(
            account, _profileId(account), _profileDoc(account), uint64(block.timestamp + 1 days)
        );
        bytes32 digest = registry.acceptanceDigest(root, a);
        bytes memory signature = _sign(account, digest);
        registry.acceptPackage(root, a, abi.encodePacked(account, signature));
        _s(string.concat(path, ".signer"), label);
        _a(string.concat(path, ".account"), account);
        _h(string.concat(path, ".profileId"), a.profileId);
        _h(string.concat(path, ".profileDocHash"), a.profileDocHash);
        _u(string.concat(path, ".deadline"), a.deadline);
        _h(string.concat(path, ".digest"), digest);
        _x(string.concat(path, ".signature"), signature);
        _x(string.concat(path, ".proof"), abi.encodePacked(account, signature));
    }

    function _startVector(string memory path, Curated memory c, uint256 index, uint256 nonce)
        internal
        returns (uint256 tokenId)
    {
        PackageItem memory item = c.works[index].item;
        uint64 deadline = uint64(block.timestamp + 7 days);
        bytes32 digest = registry.moveDigest(c.root, StreamHashing.itemHash(item), nonce, deadline);
        bytes memory signature = _sign(artist, digest);
        bytes memory request = abi.encode(
            StreamMintRequest(
                c.root,
                item,
                _proofIn(c, index),
                MoveAuthorization(nonce, deadline, abi.encodePacked(artist, signature))
            )
        );
        uint256 saleId = starter.start(auction, address(stream), request, c.works[index].media);
        tokenId = auction.auction(saleId).tokenId;
        assertEq(stream.itemHashOf(tokenId), StreamHashing.itemHash(item), "minted item");
        _x(string.concat(path, ".item"), abi.encode(item));
        _x(string.concat(path, ".media"), abi.encode(c.works[index].media));
        _hashes(string.concat(path, ".proof"), _proofIn(c, index));
        _u(string.concat(path, ".nonce"), nonce);
        _u(string.concat(path, ".deadline"), deadline);
        _h(string.concat(path, ".digest"), digest);
        _x(string.concat(path, ".signature"), signature);
        _x(string.concat(path, ".request"), request);
        _u(string.concat(path, ".tokenId"), tokenId);
        _h(string.concat(path, ".saleId"), bytes32(saleId));
    }

    function test_Vectors_Curated() public {
        Curated memory c = _curatedPackage();
        _a("curated.packageRegistry", address(registry));
        _a("curated.curationVerifier", address(verifier));
        _a("curated.stream", address(stream));
        _a("curated.editions", address(editions));
        _h("curated.root", c.root);

        // The curation signer approves the root; the registry accepts the approval.
        bytes32 evidence = _evidence(c.root);
        uint256 epoch = verifier.signerEpoch(signer1);
        bytes32 approval = verifier.approvalDigest(c.root, evidence, epoch);
        bytes memory approvalSig = _sign(signer1, approval);
        registry.registerPackage(c.root, evidence, abi.encode(signer1, approvalSig));
        _s("curated.approval.signer", CURATION_SIGNER);
        _h("curated.approval.evidenceHash", evidence);
        _u("curated.approval.signerEpoch", epoch);
        _h("curated.approval.digest", approval);
        _x("curated.approval.signature", approvalSig);
        _x("curated.approval.attestation", abi.encode(signer1, approvalSig));

        // Each party accepts; the registry accepts each signature.
        _acceptVector("curated.acceptances.0", c.root, artist, ARTIST);
        _acceptVector("curated.acceptances.1", c.root, collaborator, COLLABORATOR);
        _u("curated.acceptances.length", 2);

        // The lead artist signs each move; the real start accepts request, proof and signature.
        _startVector("curated.starts.0", c, 0, 0);
        uint256 master = _startVector("curated.starts.1", c, 1, 7);
        _startVector("curated.starts.2", c, 2, 255);
        _u("curated.starts.length", 3);

        // The edition sale of the master opens with the item, the root and its proof.
        bytes memory openData = abi.encode(c.works[1].item, c.root, _proofIn(c, 1));
        uint256 editionSale = editionAuction.open(address(editions), master, openData);
        _x("curated.editionOpen.data", openData);
        _h("curated.editionOpen.saleId", bytes32(editionSale));
    }

    // ------------------------------------------------------------------ Independent Stream

    function _independentToken() internal returns (address token) {
        bytes memory config = abi.encode(
            "SDK Vector Works",
            "SDKV",
            address(facts),
            address(directory),
            uint256(uint160(artist)),
            artist,
            address(renderer)
        );
        token = IndependentStreamDeployer(deployment.independentStream721Deployer)
            .deploy(bytes32(uint256(1)), config);
        _x("independent.deploy.config", config);
        _a("independent.deploy.workFacts", address(facts));
        _a("independent.deploy.directory", address(directory));
        _a("independent.deploy.renderer", address(renderer));
        _a("independent.deploy.owner", artist);
        _a("independent.token", token);
    }

    function _listVector(address token) internal {
        uint64 deadline = uint64(block.timestamp + 1 days);
        uint32 share = economics.economics(PRODUCT_INDEPENDENT).feeShare;
        bytes32 registration = accounts.registrationDigest(
            artist, _profileId(artist), _profileDoc(artist), deadline
        );
        bytes32 subject = independentStream.listingSubject(
            token, IIndependentStreamRegistry.Form.ERC721, address(0), share, deadline
        );
        bytes32 consent = accounts.consentDigest(address(independentStream), subject);
        IIndependentStreamRegistry.Join memory j = IIndependentStreamRegistry.Join(
            deployment.independentStream721Deployer,
            _profileId(artist),
            _profileDoc(artist),
            deadline,
            _sign(artist, registration),
            abi.encodePacked(artist, _sign(artist, consent))
        );
        independentStream.register(token, j);
        _a("independent.accounts", address(accounts));
        _a("independent.registry", address(independentStream));
        _s("independent.signer", ARTIST);
        _a("independent.artist", artist);
        _h("independent.list.profileId", j.profileId);
        _h("independent.list.profileDocHash", j.profileDocHash);
        _u("independent.list.deadline", deadline);
        _u("independent.list.feeShare", share);
        _h("independent.list.registrationDigest", registration);
        _x("independent.list.registration", j.registration);
        _h("independent.list.subject", subject);
        _h("independent.list.consentDigest", consent);
        _x("independent.list.consent", j.consent);
    }

    function test_Vectors_Independent() public {
        address token = _independentToken();
        _listVector(token);

        // A work with a collaborator: the artist approves the item, the collaborator consents
        // to the item at its royalty rate, and the real start accepts both.
        Work memory w = _work(artist, 1);
        Party[] memory parties = new Party[](2);
        parties[0] = w.item.parties[0];
        parties[1] = Party(collaborator, uint8(PartyRole.COLLABORATOR));
        w.item.parties = parties;
        ISplitWallet.Payee[] memory payees = new ISplitWallet.Payee[](2);
        payees[0] = ISplitWallet.Payee(0, collaborator, 20_000);
        payees[1] = ISplitWallet.Payee(uint256(uint160(artist)), address(0), 80_000);
        w.item.payees = payees;
        bytes32 itemHash = StreamHashing.itemHash(w.item);
        uint24 rate = 5_000;
        vm.prank(artist);
        independentStream.approveItem(token, itemHash, rate);
        bytes32 what = Core.independentConsent(itemHash, rate);
        bytes32 digest = accounts.consentDigest(token, what);
        bytes[] memory consents = new bytes[](1);
        consents[0] = abi.encodePacked(collaborator, _sign(collaborator, digest));
        bytes memory request =
            abi.encode(IIndependentStream.IndependentMint(w.item, w.media, consents));
        uint256 saleId = auction.start(token, request);
        _x("independent.start.item", abi.encode(w.item));
        _x("independent.start.media", abi.encode(w.media));
        _h("independent.start.itemHash", itemHash);
        _u("independent.start.royaltyRate", rate);
        _s("independent.start.consentSigner", COLLABORATOR);
        _h("independent.start.consentWhat", what);
        _h("independent.start.consentDigest", digest);
        _x("independent.start.consent", consents[0]);
        _x("independent.start.request", request);
        _h("independent.start.saleId", bytes32(saleId));
        _x("independent.editionOpen.data", abi.encode(w.item));
    }

    // ------------------------------------------------------------------ accounts

    function test_Vectors_Accounts() public view {
        ArtistIdentity memory next = ArtistIdentity(
            collaborator, collector, keccak256("next profile"), keccak256("next profile document")
        );
        uint256 artistId = uint256(uint160(artist));
        _a("accounts.verifyingContract", address(accounts));
        _s("accounts.signer", ARTIST);
        _u("accounts.artistId", artistId);
        _a("accounts.next.root", next.root);
        _a("accounts.next.payout", next.payout);
        _h("accounts.next.profileId", next.profileId);
        _h("accounts.next.profileDocHash", next.profileDocHash);

        bytes32 change = accounts.changeDigest(artistId, next, 3, 1_900_000_000);
        _u("accounts.change.nonce", 3);
        _u("accounts.change.deadline", 1_900_000_000);
        _h("accounts.change.digest", change);
        _x("accounts.change.signature", _sign(artist, change));

        bytes32 replacement =
            accounts.replacementDigest(artistId, next, keccak256("evidence"), 1_900_000_001);
        _h("accounts.replacement.evidenceHash", keccak256("evidence"));
        _u("accounts.replacement.deadline", 1_900_000_001);
        _h("accounts.replacement.digest", replacement);
        _x("accounts.replacement.signature", _sign(artist, replacement));

        bytes32 what = keccak256("what");
        bytes32 consent = accounts.consentDigest(address(stream), what);
        _a("accounts.consent.subject", address(stream));
        _h("accounts.consent.what", what);
        _h("accounts.consent.digest", consent);
        _x("accounts.consent.signature", _sign(artist, consent));

        bytes32 registration =
            accounts.registrationDigest(artist, keccak256("p"), keccak256("d"), 1_900_000_002);
        _h("accounts.registration.profileId", keccak256("p"));
        _h("accounts.registration.profileDocHash", keccak256("d"));
        _u("accounts.registration.deadline", 1_900_000_002);
        _h("accounts.registration.digest", registration);
        _x("accounts.registration.signature", _sign(artist, registration));
    }

    // ------------------------------------------------------------------ vault release

    function test_Vectors_Release() public view {
        IReleaseVerifier.Authorization memory a = IReleaseVerifier.Authorization(
            address(0x3333333333333333333333333333333333333333),
            CURRENCY_ETH,
            1,
            artist,
            collector,
            type(uint256).max,
            12,
            1_900_000_000
        );
        bytes32 digest = ledger.releaseDigest(a);
        _a("release.verifyingContract", address(ledger));
        _s("release.signer", ARTIST);
        _x("release.authorization", abi.encode(a));
        _h("release.digest", digest);
        _x("release.signature", _sign(artist, digest));
    }

    // ------------------------------------------------------------------ vault addresses

    function test_Vectors_Vaults() public view {
        _a("vaults.ledger", address(ledger));
        _h("vaults.initCodeHash", ledger.walletInitCodeHash());
        ISplitWallet.Payee[] memory one = new ISplitWallet.Payee[](1);
        one[0] = ISplitWallet.Payee(uint256(uint160(artist)), address(0), 100_000);
        _x("vaults.cases.0.payees", abi.encode(one));
        _a("vaults.cases.0.wallet", ledger.walletFor(one, bytes32(0)));
        ISplitWallet.Payee[] memory two = new ISplitWallet.Payee[](2);
        two[0] = ISplitWallet.Payee(0, collaborator, 30_000);
        two[1] = ISplitWallet.Payee(uint256(uint160(artist)), address(0), 70_000);
        _x("vaults.cases.1.payees", abi.encode(two));
        _a("vaults.cases.1.wallet", ledger.walletFor(two, bytes32(0)));
        _x("vaults.cases.2.payees", abi.encode(two));
        _h("vaults.cases.2.salt", keccak256("another salt"));
        _a("vaults.cases.2.wallet", ledger.walletFor(two, keccak256("another salt")));
    }

    // ------------------------------------------------------------------ statements

    function test_Vectors_Statement() public view {
        Statement memory s = Statement(
            address(stream),
            42,
            StatementKinds.CURATION_EVIDENCE,
            keccak256("sdk-vectors/statement-schema/1"),
            HashRef(HASH_SHA256, sha256("statement document")),
            "ar://0123456789012345678901234567890123456789012",
            keccak256("file"),
            bytes32(0)
        );
        bytes32 digest = statements.authorizationDigest(Role.ARTIST, s, artist, 5, 1_900_000_000);
        _a("statement.verifyingContract", address(statements));
        _s("statement.signer", ARTIST);
        _u("statement.role", uint8(Role.ARTIST));
        _x("statement.statement", abi.encode(s));
        _u("statement.nonce", 5);
        _u("statement.deadline", 1_900_000_000);
        _h("statement.digest", digest);
        _x("statement.signature", _sign(artist, digest));
    }

    // ------------------------------------------------------------------ work rules

    function _stateVector(string memory path, uint256 tokenId) internal view returns (bytes32) {
        Facts memory f = facts.factsOf(address(stream), tokenId);
        bytes32 state = rules.workStateHash(address(stream), tokenId);
        _a(string.concat(path, ".rules"), address(rules));
        _a(string.concat(path, ".token"), address(stream));
        _u(string.concat(path, ".tokenId"), tokenId);
        _u(string.concat(path, ".version"), rules.versionOf(address(stream), tokenId));
        _h(string.concat(path, ".recordFileId"), f.recordFileId);
        _s(string.concat(path, ".licenseId"), f.licenseId);
        _h(string.concat(path, ".licenseTextFileId"), f.licenseTextFileId);
        _u(string.concat(path, ".royaltyRate"), stream.workOf(tokenId).royaltyRate);
        _a(string.concat(path, ".renderer"), stream.moduleOf(Slots.RENDERER));
        _h(string.concat(path, ".stateHash"), state);
        return state;
    }

    function _royaltyVector(uint256 tokenId, Work memory w) internal {
        bytes32 state = _stateVector("rules.royalty.state", tokenId);
        uint24 rate = 4_000;
        uint64 deadline = uint64(block.timestamp + 30 days);
        bytes32 digest = _typedDigest(
            address(rules),
            keccak256(
                abi.encode(
                    rules.ROYALTY_RATE_TYPEHASH(), address(stream), tokenId, rate, state, deadline
                )
            )
        );
        bytes[] memory sigs = new bytes[](1);
        sigs[0] = abi.encodePacked(artist, _sign(artist, digest));
        _govern(
            network,
            address(rules),
            abi.encodeCall(
                rules.setRoyaltyRate,
                (address(stream), tokenId, rate, w.item, state, deadline, sigs)
            )
        );
        assertEq(stream.workOf(tokenId).royaltyRate, rate, "royalty rate changed");
        _u("rules.royalty.rate", rate);
        _u("rules.royalty.deadline", deadline);
        _h("rules.royalty.digest", digest);
        _x("rules.royalty.signature", _sign(artist, digest));
    }

    function _relicenseVector(uint256 tokenId, Work memory w) internal {
        License memory mit =
            License("MIT", _storeText(bytes("MIT License (fixture text)"), "text/plain"));
        uint64 deadline = uint64(block.timestamp + 30 days);
        _stateVector("rules.relicense.state", tokenId);
        (bytes32 state, bytes[] memory sigs) = _relicenseSigs(tokenId, mit, _list(artist), deadline);
        bytes32 digest = _typedDigest(
            address(rules),
            keccak256(
                abi.encode(
                    rules.RELICENSE_TYPEHASH(),
                    address(stream),
                    tokenId,
                    StreamHashing.licenseKey(mit.spdxId),
                    mit.textFileId,
                    state,
                    deadline
                )
            )
        );
        _govern(
            network,
            address(rules),
            abi.encodeCall(
                rules.relicense, (address(stream), tokenId, mit, w.item, state, deadline, sigs)
            )
        );
        assertEq(facts.factsOf(address(stream), tokenId).licenseId, "MIT", "relicensed");
        _s("rules.relicense.spdxId", mit.spdxId);
        _h("rules.relicense.textFileId", mit.textFileId);
        _u("rules.relicense.deadline", deadline);
        _h("rules.relicense.digest", digest);
        _x("rules.relicense.signature", _sign(artist, digest));
    }

    function _renounceVector(uint256 tokenId) internal {
        _stateVector("rules.renounce.state", tokenId);
        uint16 powers = WorkPowers.ROYALTY_RATE | WorkPowers.RELICENSE;
        (bytes32 state, uint64 deadline, bytes memory proof) =
            _renounceArgs(tokenId, powers, artist);
        bytes32 digest = _typedDigest(
            address(rules),
            keccak256(
                abi.encode(
                    rules.RENOUNCE_POWERS_TYPEHASH(),
                    address(stream),
                    tokenId,
                    powers,
                    state,
                    deadline
                )
            )
        );
        // The royalty and license powers need the network's call as well as the artist's signature.
        _govern(
            network,
            address(rules),
            abi.encodeCall(
                rules.renounce, (address(stream), tokenId, powers, state, deadline, proof)
            )
        );
        assertEq(rules.renouncedPowers(address(stream), tokenId) & powers, powers, "renounced");
        _u("rules.renounce.powers", powers);
        _u("rules.renounce.deadline", deadline);
        _h("rules.renounce.digest", digest);
        _x("rules.renounce.signature", _sign(artist, digest));
    }

    function test_Vectors_Rules() public {
        Work memory w = _work(artist, collectionId);
        w.item.license =
            License("CC-BY-4.0", _storeText(bytes("CC BY 4.0 (fixture text)"), "text/plain"));
        Work[] memory works = _one(w);
        uint256 tokenId = _soldAndOpen(_publish(works), works, 0, collector, 1 ether);
        _a("rules.verifyingContract", address(rules));
        _s("rules.signer", ARTIST);
        _royaltyVector(tokenId, w);
        _relicenseVector(tokenId, w);
        _renounceVector(tokenId);
    }
}

interface IERC5267Like {
    function eip712Domain()
        external
        view
        returns (
            bytes1 fields,
            string memory name,
            string memory version,
            uint256 chainId,
            address verifyingContract,
            bytes32 salt,
            uint256[] memory extensions
        );
}
