
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

var builder = WebApplication.CreateBuilder(args);

builder.WebHost.UseUrls("http://127.0.0.1:47831");

var app = builder.Build();

var secret = Environment.GetEnvironmentVariable("LOCK_BRIDGE_SECRET")
    ?? throw new InvalidOperationException(
        "LOCK_BRIDGE_SECRET is not configured."
    );

if (secret.Length < 32)
{
    throw new InvalidOperationException(
        "LOCK_BRIDGE_SECRET must contain at least 32 characters."
    );
}

var sdkDirectory = Environment.GetEnvironmentVariable("LOCK_SDK_DIR")
    ?? throw new InvalidOperationException(
        "LOCK_SDK_DIR is not configured."
    );

var sdk = new LockSdk(sdkDirectory);
var hardwareEnabled = string.Equals(
    Environment.GetEnvironmentVariable("LOCK_HARDWARE_ENABLED"),
    "true",
    StringComparison.OrdinalIgnoreCase
);

app.MapGet("/health", () => Results.Ok(new
{
    ok = true,
    service = "Austine HMS Lock Bridge",
    architecture = Environment.Is64BitProcess ? "x64" : "x86",
        hardwareEnabled,
initialized = sdk.Initialized
}));

app.MapPost("/initialize", (HttpRequest request) =>
{
    if (!Authorized(request, secret))
        return Results.Unauthorized();

        if (!hardwareEnabled)
    {
        return Results.Json(new
        {
            ok = false,
            hardwareEnabled = false,
            message = "Hardware initialization is disabled."
        }, statusCode: 503);
    }
var result = sdk.Initialize();

    if (result.Code != 1)
    {
        return Results.Json(new
        {
            ok = false,
            code = result.Code,
            message = result.Message
        }, statusCode: 503);
    }

    return Results.Ok(new
    {
        ok = true,
        code = result.Code,
        message = result.Message
    });
});

app.MapPost("/issue", (HttpRequest request, IssueRequest input) =>
{
    if (!Authorized(request, secret))
        return Results.Unauthorized();

        if (!hardwareEnabled)
    {
        return Results.Json(new
        {
            ok = false,
            hardwareEnabled = false,
            message = "Guest card issuance is disabled."
        }, statusCode: 503);
    }
if (!sdk.Initialized)
    {
        return Results.Json(new
        {
            ok = false,
            message = "The lock reader has not been initialized."
        }, statusCode: 409);
    }

    if (string.IsNullOrWhiteSpace(input.RoomNo) ||
        input.RoomNo.Trim().Length > 100)
    {
        return Results.BadRequest(new
        {
            ok = false,
            message = "A valid lock room number is required."
        });
    }

    if (!DateTime.TryParseExact(
        input.CheckinAt,
        "yyyy-MM-dd HH:mm:ss",
        CultureInfo.InvariantCulture,
        DateTimeStyles.None,
        out var checkin))
    {
        return Results.BadRequest(new
        {
            ok = false,
            message = "CheckinAt must use yyyy-MM-dd HH:mm:ss."
        });
    }

    if (!DateTime.TryParseExact(
        input.CheckoutAt,
        "yyyy-MM-dd HH:mm:ss",
        CultureInfo.InvariantCulture,
        DateTimeStyles.None,
        out var checkout))
    {
        return Results.BadRequest(new
        {
            ok = false,
            message = "CheckoutAt must use yyyy-MM-dd HH:mm:ss."
        });
    }

    if (checkin > DateTime.Now)
    {
        return Results.BadRequest(new
        {
            ok = false,
            message = "The check-in time cannot be in the future."
        });
    }

    if (checkout <= DateTime.Now || checkout <= checkin)
    {
        return Results.BadRequest(new
        {
            ok = false,
            message = "The checkout time must be in the future and after check-in."
        });
    }

    var result = sdk.Issue(
        input.RoomNo.Trim(),
        checkin,
        checkout
    );

    if (!result.Ok)
    {
        return Results.Json(new
        {
            ok = false,
            writeCode = result.WriteCode,
            readCode = result.ReadCode,
            cardSerial = result.CardSerial,
            flags = result.Flags,
            message = result.Message
        }, statusCode: 502);
    }

    return Results.Ok(new
    {
        ok = true,
        cardSerial = result.CardSerial,
        roomNo = result.RoomNo,
        checkinAt = result.CheckinAt,
        checkoutAt = result.CheckoutAt,
        flags = result.Flags,
        verified = true,
        message = result.Message
    });
});

app.Run();

static bool Authorized(HttpRequest request, string expected)
{
    var supplied = request.Headers["X-Lock-Bridge-Secret"].ToString();

    if (string.IsNullOrEmpty(supplied))
        return false;

    var suppliedBytes = Encoding.UTF8.GetBytes(supplied);
    var expectedBytes = Encoding.UTF8.GetBytes(expected);

    return suppliedBytes.Length == expectedBytes.Length &&
        CryptographicOperations.FixedTimeEquals(
            suppliedBytes,
            expectedBytes
        );
}

public sealed record IssueRequest(
    string RoomNo,
    string CheckinAt,
    string CheckoutAt
);

public sealed record IssueResult(
    bool Ok,
    int WriteCode,
    int ReadCode,
    string CardSerial,
    string RoomNo,
    string CheckinAt,
    string CheckoutAt,
    int Flags,
    string Message
);

public sealed record SdkResult(
    int Code,
    string Message
);

public sealed class LockSdk
{
    private const int OPR_OK = 1;

    // Defines.h:
    // LT_T5557 = 4
    private const int LOCK_TYPE = 4;

    // LockSDK.h:
    // iflags = 8 means copy card.
    // Existing guest cards remain valid.
    private const int COPY_CARD_FLAGS = 8;

    private const int WAIT_MS = 60000;

    private readonly string _directory;

    private readonly SemaphoreSlim _gate = new(1, 1);

    private IntPtr _library;

    private ConfigurationDelegate? _configuration;
    private MakeGuestCardDelegate? _makeGuestCard;
    private ReadGuestCardDelegate? _readGuestCard;

    public bool Initialized { get; private set; }

    public LockSdk(string directory)
    {
        _directory = Path.GetFullPath(directory);
    }

    public SdkResult Initialize()
    {
        _gate.Wait();

        try
        {
            if (Environment.Is64BitProcess)
            {
                return new SdkResult(
                    -100,
                    "The lock bridge must run as an x86 process."
                );
            }

            if (!Directory.Exists(_directory))
            {
                return new SdkResult(
                    -101,
                    "The SDK directory does not exist."
                );
            }

            var dllPath = Path.Combine(
                _directory,
                "LockSDK.dll"
            );

            if (!File.Exists(dllPath))
            {
                return new SdkResult(
                    -102,
                    "LockSDK.dll was not found."
                );
            }

            if (_library == IntPtr.Zero)
            {
                if (!SetDllDirectory(_directory))
                {
                    return new SdkResult(
                        -103,
                        "Unable to configure the SDK dependency directory."
                    );
                }

                _library = NativeLibrary.Load(dllPath);

                _configuration =
                    LoadFunction<ConfigurationDelegate>(
                        "TP_Configuration"
                    );

                _makeGuestCard =
                    LoadFunction<MakeGuestCardDelegate>(
                        "TP_MakeGuestCardEx2"
                    );

                _readGuestCard =
                    LoadFunction<ReadGuestCardDelegate>(
                        "TP_ReadGuestCardEx2"
                    );
            }

            var code = _configuration!(LOCK_TYPE);

            Initialized = code == OPR_OK;

            return new SdkResult(
                code,
                Initialized
                    ? "Lock SDK initialized successfully."
                    : $"Lock SDK initialization failed with code {code}."
            );
        }
        catch (Exception ex)
        {
            Initialized = false;

            return new SdkResult(
                -104,
                $"SDK initialization error: {ex.Message}"
            );
        }
        finally
        {
            _gate.Release();
        }
    }

    public IssueResult Issue(
        string roomNo,
        DateTime checkin,
        DateTime checkout
    )
    {
        _gate.Wait();

        var writeAttempted = false;
        var serial = "";

        try
        {
            if (!Initialized)
            {
                return Failure(
                    -105,
                    0,
                    "",
                    "The SDK is not initialized."
                );
            }

            var checkinText = checkin.ToString(
                "yyyy-MM-dd HH:mm:ss",
                CultureInfo.InvariantCulture
            );

            var checkoutText = checkout.ToString(
                "yyyy-MM-dd HH:mm:ss",
                CultureInfo.InvariantCulture
            );

            using var cardSerial = new NativeBuffer(128);
            using var nativeRoom = new NativeBuffer(roomNo);
            using var nativeCheckin = new NativeBuffer(checkinText);
            using var nativeCheckout = new NativeBuffer(checkoutText);

            // IMPORTANT:
            // Always use copy mode.
            // Do not change this to zero.
            //
            // Flag 8 ensures that issuing another guest card
            // does not invalidate previously issued cards.

            writeAttempted = true;

            var writeCode = _makeGuestCard!(
                cardSerial.Pointer,
                nativeRoom.Pointer,
                nativeCheckin.Pointer,
                nativeCheckout.Pointer,
                COPY_CARD_FLAGS,
                WAIT_MS
            );

            serial = cardSerial.ReadString().Trim();

            if (writeCode != OPR_OK)
            {
                return Failure(
                    writeCode,
                    0,
                    serial,
                    $"Card writing failed. SDK return code: {writeCode}."
                );
            }

            if (string.IsNullOrWhiteSpace(serial))
            {
                return Failure(
                    writeCode,
                    0,
                    "",
                    "The SDK reported a successful write but returned an empty card serial. Do not automatically retry."
                );
            }

            // Read the card back using the SDK's documented
            // TP_ReadGuestCardEx2 function.

            using var readSerial = new NativeBuffer(serial);
            using var readRoom = new NativeBuffer(128);
            using var readCheckin = new NativeBuffer(64);
            using var readCheckout = new NativeBuffer(64);
            using var readFlags = new NativeBuffer(sizeof(int));

            var readCode = _readGuestCard!(
                readSerial.Pointer,
                readRoom.Pointer,
                readCheckin.Pointer,
                readCheckout.Pointer,
                readFlags.Pointer,
                WAIT_MS
            );

            if (readCode != OPR_OK)
            {
                return Failure(
                    writeCode,
                    readCode,
                    serial,
                    $"The card was written, but readback failed. SDK return code: {readCode}. Do not automatically retry."
                );
            }

            var actualRoom = readRoom.ReadString().Trim();
            var actualCheckin = readCheckin.ReadString().Trim();
            var actualCheckout = readCheckout.ReadString().Trim();

            // TP_ReadGuestCardEx2 returns the actual card flags
            // through an int pointer.

            var actualFlags = readFlags.ReadInt32();

            // Verify room number.

            if (!string.Equals(
                actualRoom,
                roomNo,
                StringComparison.OrdinalIgnoreCase
            ))
            {
                return Failure(
                    writeCode,
                    readCode,
                    serial,
                    $"Readback room mismatch. Expected '{roomNo}', received '{actualRoom}'. Do not automatically retry."
                );
            }

            // The SDK documentation says that
            // TP_MakeGuestCardEx2 forces check-in time to
            // the current time when issuing a guest card.
            //
            // Therefore, do not compare this value with the
            // original database check-in timestamp.
            //
            // Instead, verify that the returned value is
            // a valid timestamp.

            if (!DateTime.TryParseExact(
                actualCheckin,
                "yyyy-MM-dd HH:mm:ss",
                CultureInfo.InvariantCulture,
                DateTimeStyles.None,
                out _
            ))
            {
                return Failure(
                    writeCode,
                    readCode,
                    serial,
                    $"The card returned an invalid check-in timestamp: '{actualCheckin}'. Do not automatically retry."
                );
            }

            // Verify checkout timestamp exactly.

            if (!DateTime.TryParseExact(
                actualCheckout,
                "yyyy-MM-dd HH:mm:ss",
                CultureInfo.InvariantCulture,
                DateTimeStyles.None,
                out var verifiedCheckout
            ) || verifiedCheckout != checkout)
            {
                return Failure(
                    writeCode,
                    readCode,
                    serial,
                    $"Readback checkout mismatch. Expected '{checkoutText}', received '{actualCheckout}'. Do not automatically retry."
                );
            }

            // Verify actual copy mode.
            //
            // This is the important safeguard:
            // do not report success just because we passed 8
            // to the write function.
            //
            // The SDK must return the expected flags
            // when the written card is read back.

            if (actualFlags != COPY_CARD_FLAGS)
            {
                return new IssueResult(
                    false,
                    writeCode,
                    readCode,
                    serial,
                    actualRoom,
                    actualCheckin,
                    actualCheckout,
                    actualFlags,
                    $"Card readback returned flags {actualFlags}; expected {COPY_CARD_FLAGS}. Copy mode has not been verified. Do not automatically retry."
                );
            }

            return new IssueResult(
                true,
                writeCode,
                readCode,
                serial,
                actualRoom,
                actualCheckin,
                actualCheckout,
                actualFlags,
                "Card written and readback verified. Room, check-in format, checkout and copy-mode flags were verified."
            );
        }
        catch (Exception ex)
        {
            return Failure(
                -106,
                0,
                serial,
                writeAttempted
                    ? $"An error occurred during card issuance or verification: {ex.Message} Do not automatically retry because the card may already have been written."
                    : $"Card issuance failed: {ex.Message}"
            );
        }
        finally
        {
            _gate.Release();
        }
    }

    private IssueResult Failure(
        int writeCode,
        int readCode,
        string serial,
        string message
    )
    {
        return new IssueResult(
            false,
            writeCode,
            readCode,
            serial,
            "",
            "",
            "",
            0,
            message
        );
    }

    private T LoadFunction<T>(string name)
        where T : Delegate
    {
        var address = NativeLibrary.GetExport(
            _library,
            name
        );

        return Marshal.GetDelegateForFunctionPointer<T>(
            address
        );
    }

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int ConfigurationDelegate(
        int lockType
    );

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int MakeGuestCardDelegate(
        IntPtr cardSerial,
        IntPtr roomNo,
        IntPtr checkinTime,
        IntPtr checkoutTime,
        int flags,
        int waitMs
    );

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int ReadGuestCardDelegate(
        IntPtr cardSerial,
        IntPtr roomNo,
        IntPtr checkinTime,
        IntPtr checkoutTime,
        IntPtr flags,
        int waitMs
    );

    [DllImport(
        "kernel32.dll",
        CharSet = CharSet.Unicode,
        SetLastError = true
    )]
    private static extern bool SetDllDirectory(
        string path
    );
}


public sealed class NativeBuffer : IDisposable
{
    public IntPtr Pointer { get; private set; }

    private readonly int _size;

    public NativeBuffer(int size)
    {
        if (size <= 0)
            throw new ArgumentOutOfRangeException(nameof(size));

        _size = size;
        Pointer = Marshal.AllocHGlobal(size);

        for (var i = 0; i < size; i++)
        {
            Marshal.WriteByte(Pointer, i, 0);
        }
    }

    public NativeBuffer(string value) : this(
        Math.Max(
            256,
            Encoding.ASCII.GetByteCount(value) + 1
        )
    )
    {
        var bytes = Encoding.ASCII.GetBytes(value + "\0");

        Marshal.Copy(bytes, 0, Pointer, bytes.Length);
    }

    public string ReadString()
    {
        if (Pointer == IntPtr.Zero)
            throw new ObjectDisposedException(nameof(NativeBuffer));

        return Marshal.PtrToStringAnsi(Pointer) ?? "";
    }

    public int ReadInt32()
    {
        if (Pointer == IntPtr.Zero)
            throw new ObjectDisposedException(nameof(NativeBuffer));

        if (_size < sizeof(int))
            throw new InvalidOperationException(
                "Native buffer is too small for an integer."
            );

        return Marshal.ReadInt32(Pointer);
    }

    public void Dispose()
    {
        IntPtr pointer = Pointer;

        if (pointer == IntPtr.Zero)
            return;

        Pointer = IntPtr.Zero;
        Marshal.FreeHGlobal(pointer);
    }
}
