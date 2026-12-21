package telnet

import (
	"context"
	"fmt"
	"github.com/EQEmuTools/spire/internal/env"
	"github.com/EQEmuTools/spire/internal/logger"
	"github.com/ziutek/telnet"
	"net"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Client is a telnet client
type Client struct {
	address        string
	debugging      bool
	t              *telnet.Conn
	logger         *logger.AppLogger
	dial           func() (net.Conn, error)
	commandTimeout time.Duration
	mu             sync.Mutex
}

// NewClient creates a new telnet client
func NewClient(logger *logger.AppLogger) *Client {
	return NewClientWithAddress(logger, "127.0.0.1:9000")
}

// NewClientWithAddress binds a connection to the selected server installation.
func NewClientWithAddress(logger *logger.AppLogger, address string) *Client {
	return &Client{
		address:        address,
		debugging:      env.GetInt("TELNET_DEBUG", "0") >= 3,
		logger:         logger,
		commandTimeout: 1 * time.Second,
	}
}

// NewClientWithDial lets a Live request supply a context-bound connection,
// including a private tunnel. Normal launcher probes keep their short timeout.
func NewClientWithDial(logger *logger.AppLogger, dial func() (net.Conn, error)) *Client {
	client := NewClientWithAddress(logger, "")
	client.dial = dial
	client.commandTimeout = 1500 * time.Millisecond
	return client
}

const (
	linebreak = "\n\r> "
)

// Connect connects to the telnet server
func (c *Client) Connect() (err error) {
	// If the connection is already alive, return early.
	// Single-dial Live connections skip the 1ms zero-byte write probe because
	// GC/scheduling jitter can kill a healthy socket that cannot redial.
	if c.t != nil {
		if c.dial != nil || c.isConnectionAlive() {
			return nil
		}
		c.closeLocked()
	}

	d := 2 * time.Second // Increased timeout for stability
	if runtime.GOOS == "windows" && c.dial == nil {
		d = 100 * time.Millisecond
	}

	if c.dial != nil {
		raw, dialErr := c.dial()
		if dialErr != nil {
			return dialErr
		}
		c.t, err = telnet.NewConn(raw)
		if err != nil {
			raw.Close()
		}
	} else {
		c.t, err = telnet.DialTimeout("tcp", c.address, d)
	}
	if err != nil {
		return err
	}

	defer func() {
		if r := recover(); r != nil {
			err = c.fail(fmt.Errorf("panic during Connect: %v", r))
		}
	}()

	if err = c.t.SetReadDeadline(time.Now().Add(d)); err != nil {
		return c.fail(err)
	}
	if err = c.t.SetWriteDeadline(time.Now().Add(d)); err != nil {
		return c.fail(err)
	}
	if err = c.t.SetEcho(false); err != nil {
		return c.fail(err)
	}

	if err = c.expect("assuming admin"); err != nil {
		return c.fail(err)
	}

	c.debug("\n###################################\n# Logging into World\n###################################")

	if err = c.expect(">"); err != nil {
		return c.fail(err)
	}
	if err = c.sendln("echo off"); err != nil {
		return c.fail(err)
	}
	if err = c.expect(">"); err != nil {
		return c.fail(err)
	}
	if err = c.sendln("acceptmessages off"); err != nil {
		return c.fail(err)
	}
	if err = c.expect(">"); err != nil {
		return c.fail(err)
	}

	return nil
}

// fail closes the connection and returns the error
func (c *Client) fail(err error) error {
	c.closeLocked()
	return err
}

// expect reads the telnet connection until it finds the expected string
func (c *Client) expect(d ...string) error {
	err := c.t.SkipUntil(d...)
	if err != nil {
		return c.fail(err)
	}
	return nil
}

// sendln sends a string to the telnet connection
func (c *Client) sendln(s string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = c.fail(fmt.Errorf("panic in sendln: %v", r))
		}
	}()

	buf := make([]byte, len(s)+1)
	copy(buf, s)
	buf[len(s)] = '\n'
	_, err = c.t.Write(buf)

	if err != nil {
		return c.fail(fmt.Errorf("failed to send command: %w", err))
	}

	return err
}

// CommandConfig is a configuration for a command
type CommandConfig struct {
	Command     string // the command to send
	EnforceJson bool   // error the connection if the response is not a json
	// Emote and marquee commands can acknowledge with only a console prompt.
	AllowEmptyResponse bool
}

// Command sends a command to the telnet server and returns the output
func (c *Client) Command(cmd CommandConfig) (string, error) {
	return c.CommandContext(context.Background(), cmd)
}

// CommandContext sends a command bounded by both the client's timeout and ctx.
func (c *Client) CommandContext(ctx context.Context, cmd CommandConfig) (output string, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err = ctx.Err(); err != nil {
		return "", err
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	err = c.Connect()
	if err != nil {
		return "", c.fail(err)
	}

	timeout := c.commandTimeout
	if timeout <= 0 {
		timeout = 1 * time.Second
	}
	deadline := time.Now().Add(timeout)
	if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	err = c.t.SetReadDeadline(deadline)
	if err != nil {
		return "", c.fail(err)
	}
	err = c.t.SetWriteDeadline(deadline)
	if err != nil {
		return "", c.fail(err)
	}

	if c.debugging && c.logger != nil {
		c.logger.Debug().Any("command", cmd.Command).Msg("Sending command")
	}

	err = c.sendln(cmd.Command)
	if err != nil {
		return "", c.fail(err)
	}

	defer func() {
		if r := recover(); r != nil {
			c.debug("Panic in read, close connection")
			err = c.fail(fmt.Errorf("panic in read: %v", r))
			output = ""
		}
	}()

	var data []byte
	delimiter := linebreak
	if cmd.AllowEmptyResponse {
		delimiter = "> "
	}
	for {
		start := time.Now()
		data, err = c.t.ReadUntil(delimiter)
		c.debug("Read operation took %v", time.Since(start))
		if err != nil {
			if c.logger != nil {
				c.logger.Debug().Err(err).Msg("Warning - Failed to read from telnet, this may mean World API is down and not accepting connections.")
			}
			return "", c.fail(err)
		}

		output += string(data)

		if strings.Contains(output, delimiter) {
			output = strings.Replace(output, delimiter, "", 1)
			if cmd.AllowEmptyResponse {
				output = strings.TrimSpace(output)
			}
			if c.debugging && c.logger != nil {
				c.logger.DebugVvv().
					Any("response", output).
					Any("command", cmd.Command).
					Any("enforce_json", cmd.EnforceJson).
					Any("took", time.Since(start).String()).
					Msg("Telnet response")
			}

			// if we are enforcing json, make sure the output is json
			if cmd.EnforceJson {
				if !strings.HasPrefix(output, "{") && !strings.HasSuffix(output, "}") {
					return "", c.fail(fmt.Errorf("response was not json: %v", output))
				}
			}

			return output, nil
		}
	}
}

// Close closes the telnet connection
func (c *Client) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closeLocked()
}

func (c *Client) closeLocked() {
	if c.t != nil {
		c.debug("Closing telnet connection")
		err := c.t.Close()
		if err != nil && c.logger != nil {
			c.logger.Error().Err(err).Msg("Failed to close telnet connection")
		}
		c.t = nil
	}
}

// debug logs a debug message
func (c *Client) debug(msg string, a ...interface{}) {
	if c.debugging && c.logger != nil {
		c.logger.Debug().Msgf(msg, a...)
	}
}

// isConnectionAlive checks if the connection is alive
func (c *Client) isConnectionAlive() bool {
	if c.t == nil {
		return false
	}

	// Perform a zero-byte write to check if the connection is alive
	if err := c.t.SetWriteDeadline(time.Now().Add(1 * time.Millisecond)); err != nil {
		return false
	}

	_, err := c.t.Write([]byte{})
	if err != nil {
		return false // Connection is dead
	}

	return true
}
